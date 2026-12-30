/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Every experimental feature shows one mark, and only development installs get
// its details. Layout, tooltips, focus and the popover need a real browser. Set
// BPB_VERIFY_ARTIFACTS to keep a picture of each surface.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { defineDomSuite, type DomCase, type DomContext } from '../../scripts/dom-tier.mts';
import { EXPERIMENTAL_FEATURES, type ExperimentalFeatureId } from '../../src/settings/experimental-features.ts';
import { openPeakPage } from './summit-cloud-island.dom.mts';

const HINT = /^Experimental: may change or be removed$/;
const VIEWS = [{ theme: 'light', width: 1100 }, { theme: 'dark', width: 1100 }, { theme: 'dark', width: 390 }] as const;
type View = typeof VIEWS[number] & { development: boolean };

const stub = ({ theme, development }: View) => ({
    settings: { theme },
    local: { bpbDeviceSettings: { schemaVersion: 1, settings: {
        developmentInstall: development, experimentalFeatures: { peakMap: true, stravaHeatmap: true },
    } } },
});
const shot = async ({ page, engine }: DomContext, name: string, { theme, width, development }: View) => {
    const directory = process.env.BPB_VERIFY_ARTIFACTS;
    if (directory) await page.screenshot({ path: join(directory, `${engine}-${name}-${theme}-${width}-${development ? 'dev' : 'store'}.png`) });
};

/** The labelled flask is painted, whole, on one line and explains itself on hover. */
const checkLabel = async ({ page }: DomContext, scope: string) => {
    const label = page.locator(`${scope} .bpb-experimental`);
    await label.waitFor();
    assert.equal(await label.count(), 1, 'one mark for one feature');
    assert.equal((await label.textContent())?.trim(), 'Experimental');
    assert.match(await label.getAttribute('title') ?? '', HINT);
    const box = await label.evaluate(node => {
        const { width, height, right } = node.getBoundingClientRect(), icon = node.querySelector('svg')!.getBoundingClientRect();
        return { width, height, right, icon: icon.width, page: innerWidth, line: parseFloat(getComputedStyle(node).lineHeight) };
    });
    assert.ok(box.icon >= 11 && box.width > box.icon && box.right <= box.page && box.height < box.line * 1.9, JSON.stringify(box));
};

/** The details open from the keyboard, show the whole entry, fit, move nothing and close alone. */
const checkInfo = async (context: DomContext, scope: string, id: ExperimentalFeatureId, name: string, view: View) => {
    const { page } = context, button = page.locator(`${scope} .bpb-experimental-info > button`);
    if (!view.development) { assert.equal(await button.count(), 0, 'store installs never get the details'); return; }
    await button.waitFor();
    assert.equal(await button.evaluate(node => !!node.parentElement!.closest('button, label')), false, 'never inside another control');
    await button.scrollIntoViewIfNeeded();
    const place = () => button.evaluate(node => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; });
    const before = await place();
    assert.ok(before.width >= 28 && before.height >= 28, JSON.stringify(before));
    await button.focus();
    await page.keyboard.press('Enter');
    const popover = page.locator(`${scope} .bpb-experimental-info > [popover]`);
    await popover.waitFor({ state: 'visible' });
    assert.deepEqual(JSON.parse(await popover.locator('pre').textContent() ?? ''), { id, ...EXPERIMENTAL_FEATURES[id] });
    assert.equal(await popover.locator('p').isVisible(), true, 'the page does not hide the summary');
    assert.equal(await popover.evaluate(node => getComputedStyle(node).outlineStyle), 'none', 'the panel is not ringed');
    const box = await popover.evaluate(node => {
        const { left, top, right, bottom } = node.getBoundingClientRect();
        return { left, top, right, bottom, width: innerWidth, height: innerHeight, wide: node.scrollWidth > node.clientWidth };
    });
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= box.width && box.bottom <= box.height && !box.wide, JSON.stringify(box));
    assert.deepEqual(await place(), before, 'opening moves nothing');
    await shot(context, name, view);
    const outside = await page.evaluate(() => {
        const seen = { escapes: 0 };
        addEventListener('keydown', event => { if (event.key === 'Escape') seen.escapes++; });
        (window as unknown as { seen: typeof seen }).seen = seen;
        return seen.escapes;
    });
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => (window as unknown as { seen: { escapes: number } }).seen.escapes), outside, 'Escape closes only the details');
    assert.equal(await button.evaluate(node => node === document.activeElement), true, 'focus returns');
};

const surfaces: { name: string; run(context: DomContext, view: View): Promise<void> }[] = [
    { name: 'popup', async run(context, view) {
        const { page } = context;
        await context.open('/dist/popup/popup.html');
        const button = page.locator('#open-peak-map'), neighbor = page.locator('#open-photo-editor');
        await button.waitFor();
        assert.equal(await button.getAttribute('aria-label'), 'Open peak map, experimental');
        assert.equal(await button.getAttribute('aria-description'), 'May change or be removed');
        assert.equal(await button.getAttribute('title'), 'Open peak map. Experimental: may change or be removed');
        const [own, next, flask] = await Promise.all([button, neighbor, button.locator('.bpb-experimental-corner svg')].map(item => item.boundingBox()));
        assert.deepEqual([own!.width, own!.height, own!.y], [next!.width, next!.height, next!.y], 'the mark does not resize the button');
        assert.ok(flask!.width >= 11 && flask!.x >= own!.x && flask!.x + flask!.width <= own!.x + own!.width && flask!.y + flask!.height <= own!.y + own!.height, JSON.stringify({ own, flask }));
        assert.equal(await page.locator('.bpb-experimental-info').count(), 0, 'an icon button cannot hold another button');
        await shot(context, 'popup', view);
    } },
    { name: 'map', async run(context, view) {
        await context.open('/dist/map/peak-map.html');
        await checkLabel(context, '.map-brand');
        await shot(context, 'map-closed', view);
        await checkInfo(context, '.map-brand', 'peakMap', 'map', view);
        if (view.development) return;
        // The details arrive after the page, once settings are read.
        const places = () => context.page.locator('.map-brand > :is(h1, p), .map-brand .bpb-experimental, .map-header')
            .evaluateAll(nodes => nodes.map(node => { const { y, height } = node.getBoundingClientRect(); return { y, height }; }));
        const before = await places();
        await context.page.evaluate(() => chrome.storage.local.set({ bpbDeviceSettings: { schemaVersion: 1, settings: {
            developmentInstall: true, experimentalFeatures: { peakMap: true },
        } } }));
        await context.page.locator('.map-brand .bpb-experimental-info').waitFor();
        assert.deepEqual(await places(), before, 'the details button moves nothing');
    } },
    { name: 'card', async run(context, view) {
        const { page } = context;
        await openPeakPage(context);
        await page.evaluate(theme => { document.documentElement.dataset.bpbTheme = theme; }, view.theme);
        await checkLabel(context, '#bpb-summit-cloud .bpb-peak-card-toggle');
        await shot(context, 'card-closed', view);
        await checkInfo(context, '#bpb-summit-cloud', 'summitCloud', 'card', view);
        assert.equal(await page.locator('#bpb-summit-cloud .bpb-peak-card-toggle').getAttribute('aria-expanded'), 'true');
    } },
    // The peak map puts the same card behind its own expanding heading.
    { name: 'planning', async run(context, view) {
        const { page } = context;
        await page.route('https://api.open-meteo.com/**', route => route.abort());
        await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        if (view.width < 600) await page.getByRole('button', { name: 'Peaks near this location' }).click();
        await page.locator('button[data-peak-id]').first().click();
        const trigger = page.locator('.planning-trigger', { hasText: 'Summit Cloud Cover' });
        await trigger.waitFor();
        await checkLabel(context, '.planning-trigger');
        const height = (await trigger.boundingBox())!.height;
        if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
        await page.locator('#bpb-summit-cloud footer').waitFor();
        assert.equal((await trigger.boundingBox())!.height, height, 'expanding keeps the heading height');
        assert.equal(await trigger.locator('.bpb-experimental svg').evaluate(node => getComputedStyle(node).transform), 'none', 'only the chevron turns');
        await trigger.scrollIntoViewIfNeeded();
        await shot(context, 'planning-open', view);
        await checkInfo(context, '#bpb-summit-cloud', 'summitCloud', 'planning', view);
    } },
    { name: 'access', async run(context, view) {
        await context.open('/dist/strava-heatmap/access.html');
        await checkLabel(context, 'main');
        await shot(context, 'access', view);
    } },
    { name: 'settings', async run(context, view) {
        const { page } = context;
        await context.open('/dist/options/options.html');
        await page.locator('#experimental-stravaHeatmap').waitFor();
        await page.locator('#general-experimental').scrollIntoViewIfNeeded();
        const rows = page.locator('#experimental-features .check-row');
        const heights = await rows.evaluateAll(nodes => nodes.map(node => {
            const title = node.querySelector('.title')!.getBoundingClientRect(), box = node.querySelector('input')!.getBoundingClientRect();
            return { off: Math.abs(title.top + title.height / 2 - box.top - box.height / 2), title: title.height, line: node.querySelector('.experimental-title')!.getBoundingClientRect().height };
        }));
        assert.ok(heights.length === Object.keys(EXPERIMENTAL_FEATURES).length && heights.every(({ off, title, line }) => off < 2.5 && line - title < 1), JSON.stringify(heights));
        await shot(context, 'settings-closed', view);
        await checkInfo(context, '.check-row:has(#experimental-stravaHeatmap)', 'stravaHeatmap', 'settings', view);
    } },
];

export default defineDomSuite({
    name: 'experimental marks',
    cases: surfaces.flatMap(({ name, run }) => VIEWS.flatMap(base => [true, false]
        // The store variant differs only by what is missing, so one view covers it.
        .filter(development => development || base.theme === 'light')
        .map((development): DomCase => {
            const view = { ...base, development };
            return {
                name: `${name}, ${base.theme}, ${base.width}px, ${development ? 'development' : 'store'} install`,
                viewport: { width: base.width, height: 760 }, stub: stub(view), run: context => run(context, view),
            };
        }))),
});
