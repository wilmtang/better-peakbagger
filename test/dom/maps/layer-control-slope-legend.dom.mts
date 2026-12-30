/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The slope layer's settings: a compact legend that matches the renderer, the
// accuracy comparison, and tile feedback that moves nothing around it.

import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { defineDomSuite, type DomCase } from '../../../scripts/dom-tier.mts';
import { SLOPE_BANDS } from '../../../src/maps/map-overlay-providers.ts';
import { layerLayouts, layoutName, openLayerControl, readFixture, setStatus, SLOPE_INFO, type LayerLayout } from './layer-control-fixture.mts';

const BODY = `<style>body{margin:16px;font:14px system-ui}#map{height:420px;background:#c4cdc3}</style>
    <h1>Dynamic Map</h1><div id="map"></div><h2>Following native content</h2>`;
const DETAIL = '[data-overlay="slope"]', LEGEND = `${DETAIL} .bpb-layers-legend`;

const checkLegend = async (page: Page) => {
    const rows = await page.locator(`${LEGEND} .bpb-layers-legend-item`).evaluateAll(items => items.map(item => {
        const swatch = item.querySelector('i')!, box = swatch.getBoundingClientRect(), range = document.createRange();
        range.selectNodeContents(item.lastChild!);
        const label = range.getBoundingClientRect();
        return { text: item.textContent, x: box.x, width: box.width, height: box.height, gap: label.x - box.right,
            offCenter: Math.abs(box.y + box.height / 2 - label.y - label.height / 2), decorative: swatch.getAttribute('aria-hidden'),
            color: getComputedStyle(swatch).backgroundColor, clipped: item.scrollWidth > item.clientWidth };
    }));
    assert.equal(rows.length, 5, 'every renderer band has a visible legend row');
    rows.forEach((row, index) => {
        const reading = JSON.stringify(row);
        assert.ok(row.width <= 12 && row.width === row.height, `slope legend uses compact square swatches: ${reading}`);
        assert.equal(row.x, rows[0]!.x, 'all bands use one column');
        assert.ok(row.gap >= 4 && row.offCenter <= 3 && !row.clipped, `each label sits beside its swatch: ${reading}`);
        assert.equal(row.text, SLOPE_INFO.legendEntries[index]!.label);
        assert.equal(row.decorative, 'true');
        assert.deepEqual(row.color.match(/\d+/g)?.map(Number), SLOPE_BANDS[index]!.color, 'swatches match the renderer');
    });
    // Ready shading has no status. The room kept for one must not read as a hole.
    const blank = await page.locator(DETAIL).evaluate(detail => {
        const range = document.createRange();
        const bottoms = [...detail.querySelectorAll('.bpb-layers-legend-item, .bpb-layers-legend-caption')].map(line => {
            range.selectNodeContents(line);
            return range.getBoundingClientRect().bottom;
        });
        return detail.getBoundingClientRect().bottom - Math.max(...bottoms);
    });
    assert.ok(blank <= 8, `slope settings end at their last line, not ${blank}px below it`);
};

/** Positions in the document, so scrolling to a control does not count as movement. */
const readSurroundings = (page: Page) => page.evaluate(() => ['h1', '#map', 'h2', '.bpb-layers-trigger'].map(selector => {
    const box = document.querySelector(selector)!.getBoundingClientRect();
    return [box.x + scrollX, box.y + scrollY, box.width, box.height];
}));

const checkAccuracy = async (page: Page) => {
    const accuracy = page.getByRole('button', { name: 'Accuracy', exact: true }), dialog = page.getByRole('dialog', { name: 'Slope accuracy' });
    const surroundings = await readSurroundings(page);
    await accuracy.scrollIntoViewIfNeeded();
    const place = await accuracy.boundingBox();
    await accuracy.press('Enter');
    await dialog.waitFor();
    const text = await dialog.innerText();
    for (const part of ['7–30%', '0–3%', '11–17%', '18–21%', 'Map zoom 17.00', 'This map']) assert.ok(text.includes(part), `the comparison shows ${part}`);
    assert.equal(await dialog.locator('th').evaluateAll(cells => cells.every(cell => [...cell.firstChild!.textContent!.matchAll(/\S+/g)].every(word => {
        const range = document.createRange();
        range.setStart(cell.firstChild!, word.index);
        range.setEnd(cell.firstChild!, word.index + word[0].length);
        return range.getClientRects().length === 1;
    }))), true, 'comparison headings never break inside words');
    assert.equal(await dialog.evaluate(element => {
        const box = element.getBoundingClientRect();
        return element.scrollWidth <= element.clientWidth && element.scrollTop === 0 && box.top >= 0 && box.bottom <= innerHeight;
    }), true, 'the comparison fits the window and opens at its top');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await accuracy.evaluate(element => element === document.activeElement), true, 'closing returns focus');
    assert.deepEqual(await accuracy.boundingBox(), place);
    await accuracy.click();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await accuracy.boundingBox(), place);
    assert.deepEqual(await readSurroundings(page), surroundings, 'the comparison moves nothing');
};

const checkFeedback = async (page: Page, scale: number) => {
    const surroundings = await readSurroundings(page);
    const readyHeight = await page.locator(DETAIL).evaluate(detail => detail.getBoundingClientRect().height);
    for (const status of [{ pending: true, message: 'Loading slope shading…' },
        { error: true, partial: true, retry: true, message: 'Some slope tiles couldn’t load. Available shading is still shown.' }]) {
        await setStatus(page, 'slope', { ...SLOPE_INFO, ...status });
        assert.deepEqual(await readSurroundings(page), surroundings, `“${status.message}” moves nothing outside the menu`);
        assert.equal(await page.locator(`${LEGEND} .bpb-layers-legend-item`).count(), 5, 'feedback keeps the legend');
        const fit = await page.locator(DETAIL).evaluate(detail => {
            const find = (selector: string) => detail.querySelector(selector)!, box = (selector: string) => find(selector).getBoundingClientRect();
            const text = box('.bpb-layers-feedback > span'), action = box('.bpb-layers-retry'), outer = detail.getBoundingClientRect();
            return { height: outer.height, action: { width: action.width, height: action.height, inset: outer.right - action.right },
                overlaps: action.height > 0 && text.bottom > action.top + 1 && action.bottom > text.top + 1,
                aboveCaption: text.bottom <= box('.bpb-layers-legend-caption').top + 1,
                clipped: find('.bpb-layers-feedback').scrollWidth > find('.bpb-layers-feedback').clientWidth };
        });
        const reading = JSON.stringify(fit);
        assert.ok(fit.aboveCaption && !fit.overlaps && !fit.clipped, `slope feedback stays readable: ${reading}`);
        if (status.retry) assert.ok(fit.action.width >= 44 && fit.action.width <= 60 * scale && fit.action.height >= 24 && Math.abs(fit.action.inset) <= 1,
            `Retry is a compact action at the panel edge: ${reading}`);
        if (scale < 2) assert.equal(fit.height, readyHeight, 'feedback fits beside the legend without moving what follows');
    }
};

const checkRetry = async (page: Page) => {
    const retry = page.locator(`${DETAIL} .bpb-layers-retry`);
    assert.equal(await retry.textContent(), 'Retry');
    await retry.scrollIntoViewIfNeeded();
    await retry.focus();
    const read = () => page.evaluate(([button, legend]) => {
        const box = (selector: string) => { const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect(); return [x, y, width, height]; };
        return { button: box(button!), legend: box(legend!), panel: box('.bpb-layers-panel'),
            scroll: [scrollX, scrollY, document.querySelector('.bpb-layers-panel')!.scrollTop] };
    }, [`${DETAIL} .bpb-layers-retry`, LEGEND]);
    const before = await read();
    await retry.press('Enter');
    assert.equal(await retry.getAttribute('aria-disabled'), 'true');
    assert.deepEqual(await read(), before, 'a pending retry keeps the legend and its own target still');
    await retry.press('Space');
    assert.equal(await readFixture(page, 'retries'), 1, 'a pending retry ignores repeated activation');
    await setStatus(page, 'slope', { ...SLOPE_INFO, retry: true });
    assert.deepEqual(await read(), before, 'a successful retry keeps the reading position');
    assert.equal(await retry.evaluate(element => element === document.activeElement), true);
    assert.equal(await page.locator(LEGEND).evaluate(legend => legend.scrollWidth <= legend.clientWidth), true, 'the legend has no horizontal overflow');
};

const legendCase = (layout: LayerLayout): DomCase => ({
    name: `the slope legend, comparison and feedback stay compact and still at ${layoutName(layout)}`,
    viewport: { width: layout.width, height: 900 },
    async run(context) {
        const { page } = context;
        await openLayerControl(context, BODY, layout);
        await setStatus(page, 'slope', SLOPE_INFO);
        await page.getByRole('button', { name: /^Overlays/ }).press('Enter');
        await page.locator('[data-layer="slope"] .bpb-layers-disclosure').press('Enter');
        await page.locator(LEGEND).scrollIntoViewIfNeeded();
        await checkLegend(page);
        await checkAccuracy(page);
        await checkFeedback(page, layout.scale);
        await checkRetry(page);
    },
});

// 1.2x is past the switch to the enlarged-text arrangement.
export default defineDomSuite({ name: 'layer control slope legend', cases: layerLayouts([1, 1.2, 2]).map(legendCase) });
