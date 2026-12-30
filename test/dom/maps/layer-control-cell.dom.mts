/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Cell coverage settings: swatches match the map, and no carrier choice, tile
// status or message moves the carrier rows, the slider or what follows them.

import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { defineDomSuite, type DomCase } from '../../../scripts/dom-tier.mts';
import { CELL_CARRIERS, cellStatusText } from '../../../src/maps/cell-coverage.ts';
import { assertBoxesWithin, isFocused, layerLayouts, layoutName, openLayerControl, readBoxes, setEnabled, setStatus, type LayerLayout } from './layer-control-fixture.mts';

const BODY = `<style>body{margin:16px;font:14px system-ui}#map{height:560px;background:#c4cdc3}</style>
    <h1>Dynamic Map</h1><div id="map"></div><h2>Following native content</h2>`;
const DETAIL = '[data-overlay="cell"]', FEEDBACK = `${DETAIL} .bpb-layers-feedback`, RETRY = `${DETAIL} .bpb-layers-retry`;
const LONGEST = cellStatusText({ error: true, partial: true, carriers: { att: 'failed', tmo: 'failed' } });

const cellCase = (layout: LayerLayout): DomCase => ({
    name: `cell coverage settings hold still, ${layoutName(layout)}`,
    viewport: { width: layout.width, height: 760 },
    async run(context) {
        const { page } = context;
        await openLayerControl(context, BODY, layout);
        await setEnabled(page, 'cell', true);
        await page.getByRole('button', { name: /^Overlays/ }).click();
        await page.locator('[data-layer="cell"] .bpb-layers-disclosure').click();
        const summary = page.locator('[data-layer="cell"] .bpb-layers-summary');
        assert.equal((await summary.innerText()).trim(), '3 carriers');

        const swatches = await page.locator(`${DETAIL} [data-carrier]`).evaluateAll(rows => rows.map(row => {
            const swatch = row.querySelector('i')!, label = row.querySelector('label')!, box = swatch.getBoundingClientRect();
            return { color: getComputedStyle(swatch).backgroundColor.match(/\d+/g)!.map(Number), width: box.width, height: box.height, clipped: label.scrollWidth > label.clientWidth };
        }));
        swatches.forEach((swatch, i) => assert.deepEqual(swatch, { color: [...CELL_CARRIERS[i]!.color], width: 14, height: 14, clipped: false }));

        const anchors = ['h1', '#map', 'h2', '.bpb-layers-trigger', '[data-layer="cell"]', ...CELL_CARRIERS.map(({ id }) => `${DETAIL} [data-carrier="${id}"]`),
            `${DETAIL} input[type=range]`, FEEDBACK, `${DETAIL} .map-layer-source`, DETAIL];
        const settled = async (target: Page) => { await target.locator('.bpb-layers-panel').evaluate(panel => { panel.scrollTop = panel.scrollHeight; }); return readBoxes(target, anchors); };
        const ready = await settled(page);
        const fits = async (label: string) => {
            assertBoxesWithin(ready, await settled(page), label);
            assert.equal(await page.locator(FEEDBACK).evaluate(element => element.scrollWidth <= element.clientWidth), true, `${label} is not clipped`);
        };
        await setStatus(page, 'cell', { pending: true, message: cellStatusText({ pending: true }) }); await fits('loading');
        assert.equal((await summary.innerText()).trim(), 'Loading');
        await setStatus(page, 'cell', { error: true, partial: true, retry: true, message: LONGEST }); await fits('two carriers failing');
        assert.equal((await summary.innerText()).trim(), 'Partly loaded');
        await page.locator(RETRY).focus(); const retry = await readBoxes(page, [RETRY]);
        await setStatus(page, 'cell', { pending: true, retry: true, message: cellStatusText({ pending: true }) });
        assert.equal(await isFocused(page, RETRY), true); assertBoxesWithin(retry, await readBoxes(page, [RETRY]), 'retrying');
        await setStatus(page, 'cell', {}); await fits('recovered');

        const boxes = page.locator(`${DETAIL} [data-carrier] input`);
        await page.getByRole('button', { name: 'Only T-Mobile', exact: true }).press('Enter');
        assert.deepEqual(await boxes.evaluateAll(items => items.map(item => (item as HTMLInputElement).checked)), [false, true, false]);
        assert.equal((await summary.innerText()).trim(), 'T-Mobile'); await fits('one carrier');
        await page.locator(`${DETAIL} [data-carrier="tmo"] input`).press('Space');
        assert.equal((await summary.innerText()).trim(), 'No carriers'); await fits('no carriers');
        assert.equal(await page.locator(`${FEEDBACK} > span`).first().innerText(), 'Choose a carrier to show coverage.');
        await page.locator(`${DETAIL} [data-carrier="vzw"] label`).click();
        assert.equal((await summary.innerText()).trim(), 'Verizon');
        await setEnabled(page, 'cell', false); await fits('off');
        assert.equal(await boxes.first().isDisabled(), true);
    },
});

export default defineDomSuite({ name: 'cell coverage settings', cases: layerLayouts([1, 2]).map(cellCase) });
