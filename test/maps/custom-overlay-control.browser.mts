// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureDom, browserWindow } from '../helpers/fixture-dom.mts';
import { createCustomOverlayControl } from '../../src/maps/custom-overlay-control.ts';
import { createOverlayList, createOverlayRow } from '../../src/maps/overlay-list.ts';

test('custom menu links to Settings and reuses ordered source rows without changing selection', () => {
    const dom = new FixtureDom('<main></main>', { url: 'https://www.peakbagger.com/map/MasterMap.aspx' });
    const win = dom.window, panel = win.document.querySelector('main');
    const list = createOverlayList({ document: browserWindow(win).document }); list.mount(panel as unknown as HTMLElement);
    const owner = createCustomOverlayControl({ win: browserWindow(win), list, readView: () => ({ zoom: 12 }) });
    const source = { id: 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', revision: 1, name: 'Topo', kind: 'raster',
        source: { tiles: ['https://tiles.example.com/{z}/{x}/{y}.png'], minNativeZoom: 0, maxNativeZoom: 18, scheme: 'xyz', tileSize: 256 },
        approvedOrigins: ['https://tiles.example.com'], attribution: { text: '' }, appearance: { opacity: 60, rules: [] } };
    const second = { ...source, id: 'custom:1537a032-271c-4d11-9b8c-0edc566b47c1', name: 'Contours' };
    const announce = (sources: unknown[]) => win.dispatchEvent(new win.MessageEvent('message', { source: browserWindow(win), origin: win.location.origin, data: { __bpbCustomOverlays: true,
        dir: 'toPage', type: 'registry', settingsUrl: 'chrome-extension://test-extension/options/options.html#custom-map-layers', registry: { schemaVersion: 1, revision: 1, sources }, preferences: {} } }));
    try {
        announce([source, second]);
        const link = panel.querySelector('.bpb-layers-add'); assert.equal(link.textContent, 'Add custom layer…'); assert.match(link.href, /options\/options.html#custom-map-layers$/);
        assert.equal(panel.querySelector('[data-bpb-custom-editor]'), null, 'menu has no inline editor trigger');
        const check = panel.querySelector('input[aria-label="Topo"]'); check.click(); check.focus();
        assert(check.closest('.bpb-layers-row'), 'custom layers must reuse built-in row styles');
        owner.status(source.id, { lower: true, message: 'Lower detail' });
        assert.equal(check.closest('.bpb-layers-row')!.textContent.includes('Lower detail'), false, 'normal overzoom must not replace the opacity with unexplained jargon');
        assert.match(panel.querySelector('.bpb-custom-feedback').textContent, /enlarged.*lower zoom/i);
        assert.equal(panel.querySelector('.bpb-custom-actions button:not([data-bpb-private-layer])').textContent, 'Reload');
        owner.status(source.id, { error: true, code: 'access' });
        assert.equal(panel.querySelector('.bpb-custom-actions button:not([data-bpb-private-layer])').textContent, 'Retry');
        const row = check.closest('.bpb-custom-source')!; announce([second, source]);
        assert.strictEqual(panel.querySelectorAll('.bpb-custom-source')[1], row); assert.equal(check.checked, true); assert.strictEqual(win.document.activeElement, check);
        assert.equal(owner.snapshot().custom[0].id, source.id);
        const action = row.querySelector('.bpb-custom-actions button:not([data-bpb-private-layer])');
        const sendRefresh = (type: string, intent = action.dataset.intent, ok = true) => win.dispatchEvent(new win.MessageEvent('message', { source: browserWindow(win), origin: win.location.origin,
            data: { __bpbCustomOverlays: true, dir: 'toPage', type, mapId: owner.mapId, id: source.id, revision: 1, requestId: 'request', intent, reply: { ok } } }));
        sendRefresh('refreshPending'); assert.equal(action.getAttribute('aria-disabled'), 'true');
        const intent = action.dataset.intent; check.click(); check.click();
        sendRefresh('refreshReply', intent); assert.equal(owner.snapshot().customReloads[source.id], undefined, 'late completion after Off/on cannot refresh the new selection');
        sendRefresh('refreshPending'); sendRefresh('refreshReply');
        assert.equal(owner.snapshot().customReloads[source.id], 1);
        sendRefresh('refreshPending'); owner.mode(true); sendRefresh('refreshReply');
        assert.equal(owner.snapshot().customReloads[source.id], 1, 'mode changes invalidate refresh ownership');
    } finally { owner.dispose(); win.close(); }
});

test('a slow save clears its own error, and a new owner does not inherit one', t => {
    const dom = new FixtureDom('<main></main>', { url: 'https://www.peakbagger.com/map/MasterMap.aspx' });
    const win = dom.window, page = browserWindow(win), panel = win.document.querySelector('main');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const list = createOverlayList({ document: page.document }); list.mount(panel as unknown as HTMLElement);
    const connect = () => createCustomOverlayControl({ win: page, list, readView: () => ({ zoom: 12 }) });
    const notice = () => panel.querySelector('.bpb-layers-notice').textContent, native = page.postMessage; page.postMessage = (() => {}) as typeof page.postMessage;
    const announce = (order?: readonly string[]) => win.dispatchEvent(new win.MessageEvent('message', { source: page, origin: win.location.origin,
        data: { __bpbCustomOverlays: true, dir: 'toPage', type: 'registry', registry: { schemaVersion: 1, revision: 1, sources: [], order }, preferences: {} } }));
    for (const id of ['strava', 'slope', 'snow', 'cell', 'land', 'avalanche', 'sentinel']) { const row = createOverlayRow(page.document); row.row.dataset.layer = id; list.add(id, { ...row, name: () => id, collapse() {} }); }
    const moved = ['land', 'strava', 'slope', 'snow', 'cell', 'avalanche', 'sentinel'], elsewhere = ['snow', 'land', 'strava', 'slope', 'cell', 'avalanche', 'sentinel'];
    let owner = connect();
    const toTop = (id: string) => panel.querySelector(`[data-layer="${id}"] .bpb-layers-grip`).dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    try {
        announce(); panel.querySelector('.bpb-layers-edit').click(); toTop('land'); announce(); assert.deepEqual(owner.order(), moved);
        t.mock.timers.tick(10000); assert.equal(notice(), 'Order not saved');
        announce(moved); assert.equal(notice(), '', 'the library shows the save landed');
        announce(elsewhere); assert.deepEqual(owner.order(), elsewhere, 'and this map follows other tabs again');
        toTop('land'); announce(owner.order()); t.mock.timers.tick(10000); assert.equal(notice(), '', 'an answer lost while the page slept is not a failure');
        toTop('sentinel'); t.mock.timers.tick(10000); assert.equal(notice(), 'Order not saved');
        owner.dispose(); owner = connect(); announce(moved);
        assert.equal(notice(), '', 'rebuilding the map drops an error whose order is gone');
    } finally { page.postMessage = native; owner.dispose(); list.dispose(); win.close(); }
});

test('an arrangement stands at once, saves one request at a time and can be retried', async () => {
    const dom = new FixtureDom('<main></main>', { url: 'https://www.peakbagger.com/map/MasterMap.aspx' });
    const win = dom.window, page = browserWindow(win), panel = win.document.querySelector('main'), sent: { requestId: string; order: string[] }[] = [];
    const list = createOverlayList({ document: page.document }); list.mount(panel as unknown as HTMLElement);
    for (const id of ['slope', 'snow', 'sentinel']) {
        const { item, row, checkbox, disclosure } = createOverlayRow(page.document); row.dataset.layer = id;
        list.add(id, { item, row, checkbox, disclosure, name: () => id, collapse() {} });
    }
    const owner = createCustomOverlayControl({ win: page, list, readView: () => ({ zoom: 12 }) });
    const source = { id: 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', revision: 1, name: 'Topo', kind: 'raster',
        source: { tiles: ['https://tiles.example.com/{z}/{x}/{y}.png'], minNativeZoom: 0, maxNativeZoom: 18, scheme: 'xyz', tileSize: 256 },
        approvedOrigins: ['https://tiles.example.com'], attribution: { text: '' }, appearance: { opacity: 60, rules: [] } };
    const post = (data: object) => win.dispatchEvent(new win.MessageEvent('message', { source: page, origin: win.location.origin, data: { __bpbCustomOverlays: true, dir: 'toPage', ...data } }));
    const announce = (order?: string[]) => post({ type: 'registry', registry: { schemaVersion: 1, revision: 1, sources: [source], order }, preferences: {} });
    const answer = (requestId: string, ok: boolean) => post({ type: 'arranged', mapId: owner.mapId, requestId, ok });
    const places = () => owner.order().map(id => id.split(':')[0]);
    const native = page.postMessage; page.postMessage = ((data: { type: string; requestId: string; order: string[] }) => { if (data.type === 'arrange') sent.push(data); }) as typeof page.postMessage;
    const press = (key: string) => panel.querySelector('[data-layer="snow"] .bpb-layers-grip').dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const retry = () => [...panel.querySelectorAll('.bpb-layers-link')].find(button => button.textContent === 'Retry')!;
    try {
        announce(); assert.deepEqual(places(), ['custom', 'strava', 'slope', 'snow', 'cell', 'land', 'avalanche', 'sentinel']);
        panel.querySelector('.bpb-layers-edit').click();
        press('ArrowUp'); press('ArrowUp'); press('End'); press('Home');
        assert.equal(sent.length, 1, 'a held key sends one request at a time');
        assert.deepEqual(places().slice(0, 4), ['snow', 'custom', 'strava', 'slope'], 'the map follows at once'); assert.deepEqual(owner.snapshot().order, [...owner.order()]);
        announce(); assert.equal(places()[0], 'snow', 'another announcement does not undo an unsaved arrangement');
        answer('someone-else', false); assert.equal(retry().hidden, true);
        answer(sent[0].requestId, true); assert.equal(sent.length, 2); assert.equal(sent[1].order[0], 'snow', 'the latest arrangement follows');
        answer(sent[1].requestId, false); assert.equal(retry().hidden, false); assert.equal(panel.querySelector('.bpb-layers-notice').textContent, 'Order not saved');
        announce(); assert.equal(places()[0], 'snow', 'a refused arrangement stays on this map');
        retry().click(); assert.equal(sent.length, 3); answer(sent[2].requestId, true);
        assert.equal(retry().hidden, true); assert.equal(panel.querySelector('.bpb-layers-notice').textContent, '');
        announce(['slope', source.id, 'strava', 'snow', 'cell', 'land', 'avalanche', 'sentinel']); assert.deepEqual(places().slice(0, 2), ['slope', 'custom'], 'then another tab may rearrange');
        assert.equal(sent.length, 3, 'an announced order is never sent back');
    } finally { page.postMessage = native; owner.dispose(); list.dispose(); win.close(); }
});
