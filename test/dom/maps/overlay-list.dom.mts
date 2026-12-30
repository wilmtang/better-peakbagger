/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Finding and arranging overlays in the menu: search, Edit, the grip by mouse,
// touch and keyboard, and what the menu says when an order cannot be saved.
// The saved order is stubbed; custom-overlay-schema.test.mts covers storing it.

import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { defineDomSuite, type DomCase, type DomContext } from '../../../scripts/dom-tier.mts';
import { bundleFixtureScript } from '../source-module.mts';
import { readBoxes } from './layer-control-fixture.mts';

interface ListFixture { sent: string[][]; ok: boolean; submits: number; escapes: number; state: Record<string, { enabled: boolean; opacity: number }>; strava: boolean; development: boolean; order(): string[]; paint(): void }
type ListWindow = Window & { fixture: ListFixture };
const HTML = `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/dist/css/map-layers.css"><link rel="stylesheet" href="/dist/css/experimental-mark.css"><style>
    body{margin:0;font:12px Tahoma}#map{height:600px;background:#dce6d7}label{color:inherit}input{padding:0}</style>
    <form><div id="map"></div></form><p id="after">Following native content</p>`;
const SCRIPT = `
    import { createMapLayerControl } from './src/maps/map-layer-control.ts';
    import { createCustomOverlayControl } from './src/maps/custom-overlay-control.ts';
    import { settingsSchema as schema } from './src/settings/settings-schema.ts';
    const state = schema.mapOverlayState({ slope: { enabled: true, opacity: 60 }, avalanche: { enabled: true } });
    const native = createMapLayerControl({ document,
        onToggle(id, enabled) { state[id].enabled = enabled; fixture.paint(); }, onOpacity(id, opacity) { state[id].opacity = opacity; fixture.paint(); } });
    // On Peakbagger the menu sits inside the page's own form.
    document.querySelector('form').append(native.element);
    const source = (n, name) => ({ id: 'custom:' + n + '537a032-271c-4d11-9b8c-0edc566b47c1', revision: 1, name, kind: 'raster',
        source: { tiles: ['https://tiles.example.com/{z}/{x}/{y}.png'], minNativeZoom: 0, maxNativeZoom: 18, scheme: 'xyz', tileSize: 256 },
        approvedOrigins: ['https://tiles.example.com'], attribution: { text: '' }, appearance: { opacity: 70, rules: [] } });
    const owner = createCustomOverlayControl({ win: window, list: native.list, readView: () => ({ zoom: 12 }) });
    const reply = data => window.postMessage({ __bpbCustomOverlays: true, dir: 'toPage', ...data }, location.origin);
    const fixture = window.fixture = { sent: [], ok: true, strava: true, development: false, submits: 0, escapes: 0, state, order: () => owner.order().map(id => id.replace(/^custom:(\\d).*/, 'custom$1')),
        paint() {
            native.render({ state, statuses: { snow: { error: true }, avalanche: { rating: '3 Considerable', placeLabel: 'Summit' } }, landTypes: ['BLM'], layersOff: fixture.strava ? [] : ['strava'], development: fixture.development, zoom: 12, theme: matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light' });
            native.position(document.getElementById('map').getBoundingClientRect());
        } };
    window.addEventListener('message', event => {
        if (event.data?.dir !== 'toCS' || event.data.type !== 'arrange') return;
        fixture.sent.push(event.data.order);
        reply({ type: 'arranged', mapId: event.data.mapId, requestId: event.data.requestId, ok: fixture.ok });
    });
    document.querySelector('form').addEventListener('submit', event => { event.preventDefault(); fixture.submits++; });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') fixture.escapes++; });
    reply({ type: 'registry', registry: { schemaVersion: 1, revision: 1, sources: [1, 2, 3, 4].map(n => source(n, ['Winter closures', 'County parcels', 'Old topo', 'Burn scars'][n - 1])) },
        preferences: {}, settingsUrl: 'chrome-extension://fixture/options/options.html#custom-map-layers' });
    fixture.paint();
`;
const GRIP = '.bpb-layers-grip', EDIT = '.bpb-layers-edit', PANEL = '.bpb-layers-panel', NOTICE = '.bpb-layers-notice', DISCLOSURE = '.bpb-layers-disclosure';
const DEFAULT = ['custom1', 'custom2', 'custom3', 'custom4', 'strava', 'slope', 'snow', 'cell', 'land', 'avalanche', 'sentinel'];

export const openOverlayList = async (context: DomContext) => {
    const { page } = context;
    await context.route('/map/MasterMap.aspx', HTML);
    await context.open('/map/MasterMap.aspx');
    await page.addScriptTag({ content: await bundleFixtureScript(SCRIPT) });
    await page.locator('.bpb-custom-source').first().waitFor({ state: 'attached' });
    await page.locator('.bpb-layers-trigger').click();
    return page;
};
const read = <K extends 'sent' | 'submits' | 'escapes'>(page: Page, key: K) => page.evaluate(name => (window as unknown as ListWindow).fixture[name], key) as Promise<ListFixture[K]>;
const order = (page: Page) => page.evaluate(() => (window as unknown as ListWindow).fixture.order());
const names = (page: Page) => page.locator('.bpb-layers-item:visible .bpb-layers-row-name').allTextContents();
const row = (page: Page, name: string) => page.locator('.bpb-layers-item').filter({ has: page.getByRole('checkbox', { name: new RegExp(`^${name}(, experimental)?$`) }) });
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent);
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search overlays' });

const searchCase: DomCase = {
    name: 'search finds overlays by name and content and changes nothing that is on',
    viewport: { width: 736, height: 800 },
    async run(context) {
        const page = await openOverlayList(context), field = search(page), sizes = async () => (await readBoxes(page, ['.bpb-layers-trigger', '.bpb-layers-head', EDIT, '#after']));
        assert.equal(await field.evaluate(node => node === document.activeElement), false, 'opening the menu raises no keyboard');
        const before = await sizes(), all = await names(page);
        assert.deepEqual(all.slice(0, 3), ['SNOTEL stations', 'Wildfires', 'Winter closures']); assert.equal(all.at(-1), 'Sentinel-2');
        await field.fill('BLM');
        assert.deepEqual(await names(page), ['Public lands']); assert.equal(await row(page, 'Public lands').locator('.bpb-layers-word').innerText(), 'BLM');
        assert.equal(await page.locator('.bpb-layers-count').innerText(), '2 on', 'hidden layers that are on are still counted');
        await field.fill('forest'); assert.equal(await row(page, 'Public lands').locator('.bpb-layers-word').innerText(), 'Forest Service off');
        await field.fill('snowpack'); assert.deepEqual(await names(page), ['SNOTEL stations', 'Snow depth']);
        await row(page, 'Snow depth').getByRole('checkbox').check();
        assert.equal(await row(page, 'Snow depth').locator('.bpb-layers-word').isVisible(), false, 'trouble outranks the matched word');
        await row(page, 'Snow depth').getByRole('button', { name: 'Couldn’t load', exact: true }).click();
        assert.equal(await page.getByRole('region', { name: 'Snow depth settings' }).isVisible(), true, 'a trouble word leads to its settings');
        await field.fill('experimental'); assert.deepEqual(await names(page), ['Strava heatmap', 'Cell coverage']);
        assert.equal(await row(page, 'Cell coverage').locator('.bpb-layers-word').innerText(), 'Experimental');
        await field.fill('parcels'); assert.deepEqual(await names(page), ['County parcels']);
        await field.fill('zzz'); assert.deepEqual(await names(page), []); assert.equal(await page.getByText('No overlays match “zzz”.').isVisible(), true);
        assert.equal(await page.getByRole('link', { name: 'Add custom layer…' }).isVisible(), true);
        await field.press('Enter'); assert.equal(await read(page, 'submits'), 0, 'Enter never submits the page');
        assert.deepEqual(await sizes(), before, 'searching moves neither the field nor the page');
        await field.press('Escape'); assert.equal(await field.inputValue(), ''); assert.deepEqual(await names(page), all);
        await field.fill('snow'); await page.getByRole('button', { name: 'Clear search' }).click(); assert.equal(await focused(page), 'Search overlays');
        await field.fill('snow'); await page.getByRole('button', { name: 'Clear search' }).focus(); await page.keyboard.press('Escape');
        assert.equal(await field.inputValue(), ''); assert.equal(await focused(page), 'Search overlays', 'Escape from the vanishing button keeps focus');
        await field.fill('snow'); await page.locator('.bpb-layers-trigger').click(); await page.locator('.bpb-layers-trigger').click();
        assert.equal(await field.inputValue(), '', 'each opening starts from the whole list');
        await field.press('Escape'); assert.equal(await page.locator(PANEL).isVisible(), false); assert.equal(await read(page, 'escapes'), 0, 'the page never sees these Escapes');
    },
};

const dragCase = (theme: 'light' | 'dark', touch: boolean): DomCase => ({
    name: `Edit rearranges layers by ${touch ? 'touch' : 'mouse'} in ${theme}`,
    viewport: { width: touch ? 390 : 736, height: 800 },
    touch,
    async run(context) {
        await context.page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        const page = await openOverlayList(context), edit = page.locator(EDIT), steady = () => readBoxes(page, [PANEL, EDIT, '.bpb-layers-foot', '[data-layer="slope"]', '[data-layer="avalanche"]', '#after']);
        await row(page, 'Slope angle').locator(DISCLOSURE).click(); await search(page).fill('s');
        await search(page).press('Escape'); const before = await steady();
        await edit.click();
        assert.equal(await edit.innerText(), 'Done'); assert.deepEqual(await steady(), before, 'Edit swaps controls in place');
        assert.equal(await row(page, 'Wildfires').locator(GRIP).count(), 0); assert.equal(await row(page, 'Wildfires').locator('.bpb-layers-word').innerText(), 'On top');
        assert.equal(await page.getByRole('button', { name: 'Reset order' }).getAttribute('aria-disabled'), 'true');
        const at = async (name: string) => { const box = (await row(page, name).locator('.bpb-layers-row').boundingBox())!; return { y: box.y + box.height / 2, height: box.height }; };
        const grip = async (name: string) => { const box = (await row(page, name).locator(GRIP).boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
        // Playwright can only drag a finger through Chrome's own protocol.
        const cdp = touch && context.engine === 'chrome' ? await page.context().newCDPSession(page) : null;
        const pointer = {
            down: async (x: number, y: number) => { if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); else { await page.mouse.move(x, y); await page.mouse.down(); } },
            move: async (x: number, y: number) => { if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); else await page.mouse.move(x, y, { steps: 4 }); },
            up: async () => { if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); else await page.mouse.up(); },
        };
        const from = await grip('Public lands'), target = await at('Slope angle');
        await pointer.down(from.x, from.y); await pointer.move(from.x, from.y - 10); await pointer.move(from.x, target.y - 2);
        assert.ok(Math.abs((await at('Public lands')).y - target.y) <= 3, 'the row follows the pointer'); assert.deepEqual(await order(page), DEFAULT, 'the map waits for the drop');
        assert.ok((await at('Slope angle')).y > target.y + 20, 'the others make room');
        await pointer.up();
        const moved = ['custom1', 'custom2', 'custom3', 'custom4', 'strava', 'land', 'slope', 'snow', 'cell', 'avalanche', 'sentinel'];
        assert.deepEqual(await order(page), moved); await page.waitForFunction(() => (window as unknown as ListWindow).fixture.sent.length === 1); assert.equal(await page.locator('.bpb-layers-moves').isVisible(), false, 'a drop opens no menu');
        const list = await page.locator('.bpb-layers-item').evaluateAll(items => items.map(item => (item as HTMLElement).style.transform)); assert.ok(list.every(value => !value));
        // Escape puts a held row back.
        const again = await grip('Public lands'); await pointer.down(again.x, again.y); await pointer.move(again.x, again.y + 12); await pointer.move(again.x, again.y + 90);
        await page.keyboard.press('Escape'); await pointer.up();
        assert.deepEqual(await order(page), moved); assert.equal(await edit.innerText(), 'Done', 'that Escape undid only the drag');
        // Nor does letting go over the same grip count as a tap.
        const held = await grip('Public lands'); await pointer.down(held.x, held.y); await pointer.move(held.x, held.y + 8);
        await page.keyboard.press('Escape'); await page.waitForTimeout(50); await pointer.up();
        assert.equal(await page.locator('.bpb-layers-moves').isVisible(), false, 'a canceled drag opens no menu'); assert.deepEqual(await order(page), moved);
        // A tap opens the menu instead.
        const tap = await grip('Sentinel-2'); if (touch) await page.touchscreen.tap(tap.x, tap.y); else await page.mouse.click(tap.x, tap.y);
        const menu = page.locator('.bpb-layers-moves'), panel = (await page.locator(PANEL).boundingBox())!, box = (await menu.boundingBox())!;
        assert.ok(box.y >= panel.y && box.y + box.height <= panel.y + panel.height, `the menu opens inside the panel: ${JSON.stringify({ box, panel })}`);
        assert.equal(await menu.getByRole('button', { name: 'Move down' }).isDisabled(), true); assert.equal(await focused(page), 'Move up');
        await menu.getByRole('button', { name: 'Move to top' }).click();
        assert.equal((await order(page))[0], 'sentinel'); assert.equal(await focused(page), 'Move Sentinel-2, 1 of 11');
        await page.getByRole('button', { name: 'Reset order' }).click(); assert.deepEqual(await order(page), DEFAULT);
        if (touch) {
            assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true);
            const small = await page.locator(`${EDIT}, ${GRIP}, .bpb-layers-row, .bpb-layers-foot button:not([hidden])`).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height).filter(height => height && height < 44));
            assert.deepEqual(small, [], 'every target suits a finger');
        }
        await edit.click(); assert.equal(await row(page, 'Slope angle').locator(DISCLOSURE).isVisible(), true);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing overflows the page');
    },
});

const keyboardCase: DomCase = {
    name: 'the keyboard moves layers, and a failed save says so until it works',
    viewport: { width: 320, height: 700 },
    async run(context) {
        const page = await openOverlayList(context), foot = () => readBoxes(page, ['.bpb-layers-foot', EDIT]);
        await page.locator(EDIT).press('Enter');
        const grip = row(page, 'Snow depth').locator(GRIP), rest = await foot();
        await grip.focus(); await grip.press('ArrowUp'); assert.equal((await order(page)).indexOf('snow'), 5);
        assert.equal(await focused(page), 'Move Snow depth, 6 of 11'); assert.equal(await page.locator(`${PANEL} > [role=status]`).textContent(), 'Snow depth, 6 of 11');
        await grip.press('End'); assert.equal((await order(page)).at(-1), 'snow'); await grip.press('ArrowDown'); assert.equal((await order(page)).at(-1), 'snow');
        await grip.press('Home'); assert.equal((await order(page))[0], 'snow'); assert.equal(await grip.evaluate(node => node === document.activeElement), true);
        assert.equal(await grip.evaluate(node => { const box = node.getBoundingClientRect(), view = document.querySelector('.bpb-layers-scroller')!.getBoundingClientRect(); return box.top >= view.top - 1 && box.bottom <= view.bottom + 1; }), true, 'the moved row stays in view');
        await page.evaluate(() => { (window as unknown as ListWindow).fixture.ok = false; }); await grip.press('ArrowDown');
        await page.locator(NOTICE).filter({ hasText: 'Order not saved' }).waitFor(); assert.deepEqual(await foot(), rest, 'the failure moves nothing');
        assert.equal((await order(page)).indexOf('snow'), 1, 'the map keeps the arrangement');
        const retry = page.locator('.bpb-layers-foot').getByRole('button', { name: 'Retry' });
        await page.evaluate(() => { (window as unknown as ListWindow).fixture.ok = true; }); await retry.press('Enter');
        await retry.waitFor({ state: 'hidden' }); assert.equal(await page.locator(NOTICE).textContent(), ''); assert.equal(await focused(page), 'Done', 'focus survives the vanished button');
        await page.evaluate(() => { (window as unknown as ListWindow).fixture.ok = false; }); await page.getByRole('button', { name: 'Reset order' }).press('Enter');
        await page.locator(NOTICE).filter({ hasText: 'Order not saved' }).waitFor(); assert.equal(await focused(page), 'Retry', 'a failed reset leaves focus on Retry');
        await page.evaluate(() => { (window as unknown as ListWindow).fixture.ok = true; }); await grip.press('Home'); await grip.press('ArrowDown'); await retry.waitFor({ state: 'hidden' });
        // Escape: Move menu, Edit, then the panel.
        await grip.press('Enter'); await page.keyboard.press('Escape'); assert.equal(await page.locator('.bpb-layers-moves').isVisible(), false); assert.equal(await focused(page), 'Move Snow depth, 2 of 11');
        await page.keyboard.press('Escape'); assert.equal(await page.locator(EDIT).innerText(), 'Edit'); assert.equal(await focused(page), 'Edit');
        await page.keyboard.press('Escape'); assert.equal(await page.locator(PANEL).isVisible(), false); assert.equal(await read(page, 'escapes'), 0);
    },
};

const switchedOffCase: DomCase = {
    name: 'a layer switched off in Settings leaves the list but keeps its place',
    viewport: { width: 736, height: 800 },
    async run(context) {
        const page = await openOverlayList(context), offer = (on: boolean) => page.evaluate(value => { const { fixture } = window as unknown as ListWindow; fixture.strava = value; fixture.paint(); }, on);
        const strava = page.locator('.bpb-layers-item').filter({ has: page.locator('[data-layer="strava"]') }), count = page.locator('.bpb-layers-count');
        await row(page, 'Strava heatmap').getByRole('checkbox').check(); await search(page).fill('s'); assert.equal(await count.innerText(), '3 on');
        await offer(false);
        assert.equal(await count.innerText(), '2 on', 'it no longer counts as on'); assert.equal((await names(page)).includes('Strava heatmap'), false);
        await search(page).fill('strava'); assert.deepEqual(await names(page), []); await search(page).press('Escape');
        assert.equal(await strava.evaluate(node => node.getBoundingClientRect().height), 0, 'no empty list item stays behind');
        await page.locator(EDIT).click(); const grip = row(page, 'Slope angle').locator(GRIP); await grip.focus(); assert.equal(await focused(page), 'Move Slope angle, 5 of 10');
        await grip.press('ArrowUp'); assert.equal(await focused(page), 'Move Slope angle, 4 of 10', 'one press moves past one row the user can see');
        const moved = ['custom1', 'custom2', 'custom3', 'slope', 'custom4', 'strava', 'snow', 'cell', 'land', 'avalanche', 'sentinel'];
        assert.deepEqual(await order(page), moved, 'the arrangement keeps the place of the layer that is away');
        await grip.press('ArrowDown'); assert.deepEqual(await order(page), ['custom1', 'custom2', 'custom3', 'custom4', 'slope', 'strava', 'snow', 'cell', 'land', 'avalanche', 'sentinel']);
        // Dragging measures only the rows that are there.
        const middle = async (name: string, part: string) => { const box = (await row(page, name).locator(part).boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
        const from = await middle('Snow depth', GRIP), to = await middle('Slope angle', GRIP);
        await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x, to.y - 2, { steps: 4 }); await page.mouse.up();
        assert.deepEqual((await order(page)).slice(4, 7), ['snow', 'slope', 'strava']);
        await offer(true); assert.equal(await row(page, 'Slope angle').locator(GRIP).getAttribute('aria-label'), 'Move Slope angle, 6 of 11');
        assert.deepEqual((await names(page)).slice(6, 9), ['Snow depth', 'Slope angle', 'Strava heatmap'], 'it comes back where it was');
        await page.waitForFunction(() => (window as unknown as ListWindow).fixture.sent.at(-1)?.includes('strava'));
        // Leaving while its own grip has the Move menu open closes the menu.
        await row(page, 'Strava heatmap').locator(GRIP).press('Enter'); await offer(false);
        assert.equal(await page.locator('.bpb-layers-moves').isVisible(), false); await page.evaluate(() => new Promise(requestAnimationFrame)); assert.equal(await focused(page), 'Done', 'focus moves to a control that stays');
    },
};

const rewindCase: DomCase = {
    name: 'closing a scrolled menu scrolls nothing, and it opens again at the top',
    viewport: { width: 736, height: 420 },
    async run(context) {
        const page = await openOverlayList(context), list = page.locator('.bpb-layers-scroller'), top = () => list.evaluate(node => node.scrollTop);
        await list.evaluate(node => { node.scrollTop = node.scrollHeight; }); assert.ok(await top() > 50, 'the list scrolls here');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        // A location menu on the map closes on any scroll, even one it is not in.
        const late = await page.evaluate(async trigger => {
            let count = 0; const heard = () => { count++; }; window.addEventListener('scroll', heard, true);
            document.querySelector<HTMLElement>(trigger)!.click();
            for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
            window.removeEventListener('scroll', heard, true); return count;
        }, '.bpb-layers-trigger');
        assert.equal(await page.locator(PANEL).isVisible(), false); assert.equal(late, 0);
        await page.locator('.bpb-layers-trigger').click(); assert.equal(await top(), 0);
    },
};

const limitCase: DomCase = {
    name: 'a fourth custom layer and imagery that hides the rest are explained in place',
    viewport: { width: 736, height: 800 },
    async run(context) {
        const page = await openOverlayList(context), before = await readBoxes(page, [PANEL, '.bpb-layers-foot']);
        for (const name of ['Winter closures', 'County parcels', 'Old topo']) await row(page, name).getByRole('checkbox').check();
        assert.match((await page.locator('.bpb-layers-trigger').getAttribute('aria-label'))!, /5 active/, 'the button counts custom layers');
        await row(page, 'Burn scars').getByRole('checkbox').click();
        assert.equal(await row(page, 'Burn scars').getByRole('checkbox').isChecked(), false); assert.equal(await page.locator(NOTICE).innerText(), 'Up to 3 custom layers at once');
        assert.deepEqual(await readBoxes(page, [PANEL, '.bpb-layers-foot']), before);
        await row(page, 'Old topo').getByRole('checkbox').uncheck(); assert.equal(await page.locator(NOTICE).textContent(), '');
        await row(page, 'Sentinel-2').getByRole('checkbox').check(); assert.equal(await page.getByText('Hidden', { exact: true }).count(), 0, 'nothing lies below it yet');
        await page.locator(EDIT).click(); await row(page, 'Sentinel-2').locator(GRIP).press('Home'); await row(page, 'Sentinel-2').locator(GRIP).press('ArrowDown'); await page.locator(EDIT).click();
        assert.equal(await row(page, 'Slope angle').locator('.bpb-layers-word').innerText(), 'Hidden'); assert.equal(await row(page, 'Winter closures').locator('.bpb-layers-word').isVisible(), false, 'a layer above it still shows');
        assert.equal(await row(page, 'Public lands').locator('.bpb-layers-word').isVisible(), false, 'an overlay that is off is not called hidden');
        await row(page, 'Slope angle').locator(DISCLOSURE).click(); await row(page, 'Slope angle').getByText('Sentinel-2 covers this layer. Move it down or lower its opacity.').waitFor();
        await page.evaluate(() => { const { fixture } = window as unknown as ListWindow; fixture.state.sentinel!.opacity = 60; fixture.paint(); });
        assert.equal(await row(page, 'Slope angle').locator('.bpb-layers-word').isVisible(), false);
    },
};

export default defineDomSuite({ name: 'overlay list', cases: [searchCase, dragCase('light', false), dragCase('dark', false), dragCase('light', true), keyboardCase, switchedOffCase, rewindCase, limitCase] });
