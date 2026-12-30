/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A custom layer's row matches the built-in rows in the Overlays menu, and its
// status changes keep every control in place. The layer registry and tile
// states are stubbed: this checks presentation, not loading.

import assert from 'node:assert/strict';
import { defineDomSuite, type DomCase, type DomContext } from '../../../scripts/dom-tier.mts';
import { bundleFixtureScript } from '../source-module.mts';

interface LayerMenuFixture { paint(): void; status(state: object): void; name(value: string): void }
type FixtureWindow = Window & { fixture: LayerMenuFixture };

const HTML = `<!doctype html><link rel="stylesheet" href="/dist/css/map-layers.css"><link rel="stylesheet" href="/dist/css/experimental-mark.css"><style>
    body{margin:0;font:12px Tahoma}#map{height:600px;background:#dce6d7}#after{height:200px}label{color:inherit}input{padding:0}
    </style><form><div id="map"></div></form><p id="after">Following native content</p>`;
const SCRIPT = `
    import { createMapLayerControl } from './src/maps/map-layer-control.ts';
    import { createCustomOverlayControl } from './src/maps/custom-overlay-control.ts';
    import { settingsSchema } from './src/settings/settings-schema.ts';
    const native = createMapLayerControl({ document });
    document.body.append(native.element);
    const owner = createCustomOverlayControl({ win: window, list: native.list, readView: () => ({ zoom: 12 }) });
    const id = 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1';
    const source = { id, revision: 1, name: 'My topo', kind: 'raster',
        source: { tiles: ['https://tiles.example.com/{z}/{x}/{y}.png'], minNativeZoom: 0, maxNativeZoom: 18, scheme: 'xyz', tileSize: 256 },
        approvedOrigins: ['https://tiles.example.com'], attribution: { text: '' }, appearance: { opacity: 60, rules: [] } };
    const paint = () => {
        native.render({ state: settingsSchema.mapOverlayState({ slope: { enabled: true, opacity: 60 } }), zoom: 12,
            theme: matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light' });
        native.position(document.getElementById('map').getBoundingClientRect());
    };
    const announce = () => window.dispatchEvent(new MessageEvent('message', { source: window, origin: location.origin, data: {
        __bpbCustomOverlays: true, dir: 'toPage', type: 'registry', registry: { schemaVersion: 1, revision: 1, sources: [source] },
        preferences: {}, settingsUrl: 'chrome-extension://fixture/options/options.html#custom-map-layers' } }));
    window.fixture = { paint, status: state => owner.status(id, state), name: value => { source.name = value; announce(); } };
    announce(); paint();
`;

const openMenu = async (context: DomContext) => {
    const { page } = context;
    await context.route('/map/MasterMap.aspx', HTML);
    await context.open('/map/MasterMap.aspx');
    await page.addScriptTag({ content: await bundleFixtureScript(SCRIPT) });
    await page.getByRole('button', { name: /^Overlays/ }).click();
    const custom = page.locator('.bpb-custom-source');
    await custom.locator('input[type=checkbox]').check();
    return custom;
};
const setStatus = (page: DomContext['page'], state: object) => page.evaluate(next => (window as unknown as FixtureWindow).fixture.status(next), state);

/** The same parts of a built-in row and of the custom row. */
const readRows = (page: DomContext['page']) => page.evaluate(() => {
    const read = (row: Element) => ['input', '.bpb-layers-row-name', '.bpb-layers-summary', '.bpb-layers-chevron'].map(selector => {
        const node = row.querySelector(selector)!, box = node.getBoundingClientRect(), style = getComputedStyle(node);
        return { x: box.x, width: box.width, height: box.height, font: style.font, color: style.color };
    });
    return { builtIn: read(document.querySelector('[data-layer=slope]')!), custom: read(document.querySelector('.bpb-custom-source .bpb-layers-row')!) };
});
const readAnchors = (page: DomContext['page']) => page.evaluate(() => [
    ...['.bpb-layers-trigger', '.bpb-custom-source .bpb-layers-row', '.bpb-custom-actions', '#after'].map(selector => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return [box.x, box.y, box.width, box.height];
    }), [window.scrollY]]);

const rowCase = (width: number, theme: 'light' | 'dark'): DomCase => ({
    name: `custom rows match built-in rows and stay put through tile states at ${width}px ${theme}`,
    viewport: { width, height: 800 },
    async run(context) {
        const { page } = context;
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        const custom = await openMenu(context), summary = custom.locator('.bpb-layers-row'), disclosure = custom.locator('.bpb-layers-disclosure');
        for (const scale of [1, 1.5]) {
            await page.evaluate(fontScale => {
                document.querySelector<HTMLElement>('.bpb-map-layers')!.style.fontSize = `${13 * fontScale}px`;
                (window as unknown as FixtureWindow).fixture.paint();
            }, scale);
            await setStatus(page, { message: 'Loaded' });
            const rows = await readRows(page);
            rows.builtIn.forEach((expected, index) => {
                const actual = rows.custom[index]!, label = `row part ${index} at ${scale}x`;
                assert.equal(actual.x, expected.x, `${label} shares horizontal alignment`);
                assert.equal(actual.font, expected.font, `${label} font`);
                assert.equal(actual.color, expected.color, `${label} color`);
                // The checkbox and chevron also share their size.
                if (index === 0 || index === 3) assert.deepEqual([actual.width, actual.height], [expected.width, expected.height], `${label} size`);
            });

            const isOpen = () => custom.locator('.bpb-layers-details').isVisible();
            await disclosure.focus();
            await disclosure.press('Space');
            assert.equal(await isOpen(), true);
            const slider = custom.getByRole('slider', { name: 'My topo opacity' }), previous = Number(await slider.inputValue());
            await slider.focus();
            await slider.press('ArrowRight');
            assert.equal(Number(await slider.inputValue()), previous + 1);

            const retry = custom.locator('.bpb-custom-actions button:not([data-bpb-private-layer])');
            await retry.focus();
            const before = await readAnchors(page);
            for (const state of [{ pending: true, message: 'Loading tiles' }, { error: true, code: 'access', message: 'Source unavailable' },
                { message: 'Loaded' }, { lower: true, message: 'Lower detail' }]) {
                await setStatus(page, state);
                const after = await readAnchors(page);
                assert.ok(after.every((box, index) => box.every((value, axis) => Math.abs(value - before[index]![axis]!) <= 1)),
                    `${state.message} keeps actions and native content anchored: ${JSON.stringify({ before, after })}`);
                assert.equal(await retry.evaluate(node => node === document.activeElement), true, `${state.message} preserves focus`);
            }
            assert.ok(!(await summary.innerText()).includes('Lower detail'));
            assert.ok((await custom.locator('.bpb-custom-feedback').innerText()).includes('enlarged tiles'));
            assert.equal(await custom.locator('[data-bpb-private-layer]').isVisible(), false);
            await disclosure.press('Space');
            assert.equal(await isOpen(), false);
        }
        await page.evaluate(() => (window as unknown as FixtureWindow).fixture.name('A custom layer with a long descriptive name that needs room'));
        assert.equal(await custom.evaluate(node => node.scrollWidth <= node.clientWidth), true, 'long layer names wrap within the menu');
    },
});

export default defineDomSuite({ name: 'custom layer menu',
    cases: [736, 320].flatMap(width => (['light', 'dark'] as const).map(theme => rowCase(width, theme))) });
