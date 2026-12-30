/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Overlays menu from opening to closing: rows, details and actions stay put
// through every provider state, by pointer and by keyboard. Each step continues
// from the menu the step before it left open, as a visit does.

import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import { defineDomSuite, type DomCase } from '../../../scripts/dom-tier.mts';
import { publicLandInfo } from '../../../src/maps/map-overlay-providers.ts';
import { assertBoxesWithin, isFocused, layerLayouts, layoutName, openLayerControl, patchStatus, readBoxes, readFixture, setEnabled, setStatus,
    SLOPE_INFO, type LayerLayout, type LayerWindow } from './layer-control-fixture.mts';

// Every enlarged row fits, so a click or focus never scrolls the list itself.
const windowHeight = (scale: number) => scale === 1 ? 800 : 1000;
const BODY = `<style>body{margin:16px;font:14px system-ui}#map{height:240px;margin-top:36px;background:#c4cdc3}</style>
    <div id="map"></div><h2>Following native content</h2>`;
const PANEL = '.bpb-layers-panel', SCROLLER = '.bpb-layers-scroller', TRIGGER = '.bpb-layers-trigger', OPEN_DETAIL = '.bpb-layers-detail:not([hidden])';
const row = (layer: string, part = '') => `[data-layer="${layer}"]${part && ` ${part}`}`;
const STATUS = '.bpb-layers-row-status';
const isOn = (locator: Locator) => locator.evaluate(element => element === document.activeElement);
const panelScroll = (page: Page) => page.locator(SCROLLER).evaluate(scroller => scroller.scrollTop);
const scrollPanelToTop = (page: Page) => page.locator(SCROLLER).evaluate(scroller => { scroller.scrollTop = 0; });
/** The owner repositions the menu after each window resize. */
const reposition = (page: Page) => page.evaluate(() =>
    (window as unknown as LayerWindow).layers.control.position(document.querySelector('#map')!.getBoundingClientRect()));

interface Menu {
    page: Page;
    layout: LayerLayout;
    trigger: Locator;
    /** The closed trigger's place, which it keeps whatever the menu does. */
    closedTrigger: number[];
    /** Trigger, rows, map and following content. */
    read(): Promise<number[][]>;
    /** Fails if any of them moved since settings last opened or closed, or since `from`. */
    still(label: string, from?: number[][]): Promise<void>;
    /** Opens one overlay's settings, or none. Only rows below them may move. */
    show(layer?: string): Promise<void>;
}

const caretTurn = (page: Page) => page.locator(`${TRIGGER} .bpb-layers-caret`).evaluate(caret => getComputedStyle(caret).transform);

const openMenu = async (page: Page, layout: LayerLayout): Promise<Menu> => {
    const { width, scale } = layout, trigger = page.getByRole('button', { name: /^Overlays/ });
    assert.equal(await page.locator(PANEL).isVisible(), false);
    assert.equal(await page.locator(`${TRIGGER} .bpb-layers-caret`).isVisible(), true);
    assert.equal(await caretTurn(page), 'none');
    const closed = await readBoxes(page, [TRIGGER, 'h2']);
    await trigger.click();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(await caretTurn(page), 'matrix(-1, 0, 0, -1, 0, 0)');
    // The open panel floats over a short map's neighbours.
    assert.deepEqual(await readBoxes(page, [TRIGGER, 'h2']), closed, 'opening moves neither the button nor page content');
    // One compact row per overlay between the search field and the footer, so the
    // limit follows the overlay list instead of pinning how many overlays exist.
    // Only enlarged names may wrap, which depends on how wide the system font is.
    const rows = await page.locator('.bpb-layers-row').evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.layer!));
    const wrappedNames = scale === 1 ? 0 : await page.locator('.bpb-layers-row-name').evaluateAll(names => names.reduce((extra, name) =>
        extra + name.getBoundingClientRect().height - parseFloat(getComputedStyle(name).lineHeight), 0));
    const [panel] = await readBoxes(page, [PANEL]);
    assert.ok(panel![2]! <= 233 && panel![3]! <= (rows.length * 36 + 8 + 46 + 36) * scale + wrappedNames,
        `the overview is compact: ${JSON.stringify({ panel, rows, wrappedNames })}`);

    // Every row stays reachable when the window itself is short.
    await page.setViewportSize({ width, height: 240 });
    await reposition(page);
    await page.waitForFunction(selector => document.querySelector(selector)!.getBoundingClientRect().bottom <= innerHeight, PANEL);
    const last = page.locator('.bpb-layers-row').last();
    await last.scrollIntoViewIfNeeded();
    const lastBox = (await last.boundingBox())!;
    assert.ok(lastBox.y >= 0 && lastBox.y + lastBox.height <= 241, `the last row is reachable in a short window: ${JSON.stringify(lastBox)}`);
    await scrollPanelToTop(page);
    await page.setViewportSize({ width, height: windowHeight(scale) });
    await reposition(page);
    const [map, button] = await readBoxes(page, ['#map', TRIGGER]);
    assert.ok(Math.abs(button![0]! - map![0]! - 10) <= 1 && Math.abs(panel![0]! - button![0]!) <= 1, 'button and menu share the map’s left inset');
    assert.equal(await page.locator(`${PANEL} [aria-label="Base map"]`).count(), 0);

    // Enlarged settings grow with a longer message, which moves the rows below them.
    let shown: string | undefined;
    const read = () => readBoxes(page, [TRIGGER, ...rows.filter((_, index) => scale === 1 || !shown || index <= rows.indexOf(shown)).map(id => row(id)), '#map', 'h2']);
    const opened = await read();
    let base = opened;
    const show = async (layer?: string) => {
        for (const id of rows) if (id !== layer && await page.locator(row(id)).getAttribute('data-selected') === 'true') await page.locator(row(id, '.bpb-layers-disclosure')).click();
        await scrollPanelToTop(page);
        shown = undefined;
        assertBoxesWithin(opened, await read(), 'closing settings restores the overview; it');
        const through = [TRIGGER, ...rows.slice(0, layer ? rows.indexOf(layer) + 1 : rows.length).map(id => row(id)), '#map', 'h2'], before = await readBoxes(page, through);
        if (layer) await page.locator(row(layer, '.bpb-layers-disclosure')).click();
        assertBoxesWithin(before, await readBoxes(page, through), `${layer} settings`);
        shown = layer;
        base = await read();
    };
    return { page, layout, trigger, closedTrigger: closed[0]!, read, show, still: async (label, from = base) => assertBoxesWithin(from, await read(), label) };
};

const checkRows = async ({ page, still }: Menu) => {
    for (const id of ['slope']) {
        const caption = page.locator(row(id, '.bpb-layers-value-label'));
        assert.equal(await caption.textContent(), 'Opacity');
        assert.equal(await caption.evaluate(element => {
            const inner = element.getBoundingClientRect(), label = element.closest('label')!.getBoundingClientRect();
            return inner.left >= label.left && inner.right <= label.right && inner.top >= label.top && inner.bottom <= label.bottom;
        }), true, `${id}: the opacity caption fits its toggle`);
    }
    const toggle = page.locator(row('land', 'input')), name = page.locator(row('land', '.bpb-layers-row-name'));
    const [label, whole] = await readBoxes(page, [row('land', 'label'), row('land')]);
    assert.ok(label![2]! >= whole![2]! * .7, 'the visibility toggle gets most of the row');
    await name.click();
    assert.equal(await toggle.isChecked(), true);
    await still('turning a layer on');
    assert.equal(await page.locator(OPEN_DETAIL).count(), 0, 'turning a layer on opens no settings');
    const toggles = await readFixture(page, 'toggles');
    await page.locator(row('land', '.bpb-layers-disclosure')).click();
    assert.equal(await toggle.isChecked(), true, 'opening settings never toggles the layer');
    assert.equal(await readFixture(page, 'toggles'), toggles);
    await page.locator(row('land', '.bpb-layers-disclosure')).click();
    await name.click();
    assert.equal(await toggle.isChecked(), false);
    await still('turning a layer off');
    await toggle.focus();
    for (const checked of [true, false]) {
        await toggle.press('Space');
        assert.equal(await toggle.isChecked(), checked);
        await still('toggling by keyboard');
    }
};

const setLand = (page: Page, status: object, point: [number, number, number, number] | null = null) =>
    setStatus(page, 'land', { ...publicLandInfo(point), ...status });

const checkLandTypes = async (page: Page) => {
    await page.locator(row('land', 'input')).check();
    const all = page.getByRole('checkbox', { name: 'All land types', exact: true });
    const only = page.getByRole('button', { name: 'Show only BLM land', exact: true });
    await only.scrollIntoViewIfNeeded();
    await only.focus();
    const read = async () => ({ boxes: await readBoxes(page, [PANEL, '[data-overlay="land"]', '[data-land-type="BLM"]', '[data-land-type="USFS"]', '#map', 'h2']),
        scroll: [await page.evaluate(() => scrollY), await panelScroll(page)] });
    const before = await read();
    await only.press('Enter');
    assert.equal(await all.evaluate(input => (input as HTMLInputElement).indeterminate), true);
    assert.equal(await page.getByRole('checkbox', { name: 'BLM land', exact: true }).isChecked(), true);
    assert.equal(await page.getByRole('checkbox', { name: 'USFS land', exact: true }).isChecked(), false);
    for (const status of [{ pending: true, message: 'Loading public lands' }, { error: true, retry: true, message: 'Land coverage couldn’t load. Try again.' }, { message: '' }]) {
        await setLand(page, status);
        assert.deepEqual(await read(), before, 'provider feedback moves no land type');
        assert.equal(await isOn(only), true);
    }
    await all.focus();
    await all.press('Space');
    assert.equal(await all.isChecked(), true);
    await all.press('Space');
    assert.equal(await all.isChecked(), false);
    await page.getByText('Select a land type.', { exact: true }).waitFor();
    assert.deepEqual(await read(), before, 'an empty selection moves nothing');
    await all.press('Space');
};

const checkLandPermission = async (page: Page) => {
    const allow = page.getByRole('button', { name: 'Allow BC land maps', exact: true });
    await setEnabled(page, 'land', true);
    await setLand(page, { permission: true, retry: true, message: 'Allow BC parcel maps.' }, [-125, 53, -124, 54]);
    await allow.scrollIntoViewIfNeeded();
    const place = await allow.boundingBox(), scroll = await panelScroll(page);
    await allow.focus();
    for (const status of [{ pending: true, message: 'Allow BC parcel maps.' }, { pending: false, error: true, message: 'BC access not granted.' }]) {
        await patchStatus(page, 'land', status);
        assert.deepEqual(await allow.boundingBox(), place, 'a permission decision keeps its action in place');
        assert.equal(await panelScroll(page), scroll, 'a permission decision keeps the reading position');
        assert.equal(await isOn(allow), true);
    }
    assert.equal(await page.getByRole('link', { name: 'BC Crown land rules', exact: true }).isVisible(), true);
    await patchStatus(page, 'land', { partial: true, pending: false, message: 'BC maps need access. Other land coverage is shown.' });
    assert.equal(await page.locator(row('land', STATUS)).textContent(), 'Partly loaded');
    assert.deepEqual(await allow.boundingBox(), place, 'partial coverage keeps the action in place');
    await setEnabled(page, 'land', false);
    await setLand(page, {});
    await scrollPanelToTop(page);
};

const checkDetails = async ({ page, show }: Menu) => {
    for (const id of ['sentinel', 'slope', 'land', 'snotel', 'slope']) {
        await show(id);
        assert.equal(await page.locator(OPEN_DETAIL).count(), 1);
        if (id !== 'land') continue;
        const guidance = page.getByRole('link', { name: 'BLM camping rules', exact: true });
        assert.equal(await guidance.isVisible(), true);
        await guidance.focus();
        assert.equal(await isOn(guidance), true);
        assert.equal(await guidance.getAttribute('href'), 'https://www.blm.gov/programs/recreation/camping');
        assert.deepEqual(await page.locator(`${OPEN_DETAIL} [data-land-type] label`).allTextContents(), ['BLM', 'USFS', 'Other federal', 'State', 'Local / district', 'Tribal']);
        const [detail, panel] = await readBoxes(page, [OPEN_DETAIL, PANEL]);
        assert.ok(detail![0]! >= panel![0]! && detail![0]! + detail![2]! <= panel![0]! + panel![2]!, 'land settings stay within the compact width');
        await checkLandTypes(page);
        await checkLandPermission(page);
    }
};

const checkOpacityDrag = async ({ page, read }: Menu) => {
    const slider = page.getByRole('slider', { name: 'Slope angle opacity' });
    await slider.focus();
    const before = await read();
    const drag = await slider.evaluate((element, value) => {
        const legends = [...document.querySelectorAll('.bpb-layers-legend')], nodes = legends.map(legend => [...legend.childNodes]);
        const immediate = [0, 25, 50, 75, 100, 60].every(opacity => {
            (element as HTMLInputElement).value = String(opacity);
            element.dispatchEvent(new Event('input', { bubbles: true }));
            return document.querySelector(value)!.textContent === `${opacity}%`;
        });
        return { immediate, focused: document.activeElement === element,
            reused: legends.every((legend, index) => [...legend.childNodes].every((node, at) => node === nodes[index]![at])) };
    }, row('slope', '.bpb-layers-value-number'));
    assert.deepEqual(drag, { immediate: true, focused: true, reused: true }, 'opacity updates at once and reuses unchanged legends');
    assert.deepEqual(await read(), before, 'dragging opacity moves nothing');
};

const PARTIAL = 'Some slope tiles couldn’t load. Available shading is still shown.';
const checkSlopeRecovery = async ({ page, layout, read }: Menu) => {
    const setSlope = (status: object) => setStatus(page, 'slope', { ...SLOPE_INFO, ...status });
    const failed = { error: true, retry: true, message: 'Some tiles could not load.' }, rowStatus = page.locator(row('slope', STATUS));
    await setSlope(failed);
    const action = page.getByRole('button', { name: /^(Retry|Reload)$/ });
    await action.scrollIntoViewIfNeeded();
    await action.focus();
    const before = { boxes: await read(), action: await action.boundingBox(), scroll: await panelScroll(page) };
    const still = async (label: string) => {
        assert.deepEqual({ boxes: await read(), action: await action.boundingBox(), scroll: await panelScroll(page) }, before, `${label} moves nothing`);
        assert.equal(await isOn(action), true, `${label} keeps focus`);
    };
    assert.equal(await rowStatus.textContent(), 'Couldn’t load');
    await setEnabled(page, 'sentinel', true);
    await patchStatus(page, 'sentinel', { pending: false, error: true, captureError: true, message: 'Capture search failed. Previous imagery shown.' });
    assert.equal(await page.locator(row('sentinel', STATUS)).textContent(), 'Search failed');
    await still('another layer’s error');
    await setEnabled(page, 'sentinel', false);
    await patchStatus(page, 'sentinel', { error: false, captureError: false, message: '' });
    await setSlope({ error: true, partial: true, retry: true, message: PARTIAL });
    await still('a partial load');
    assert.equal(await rowStatus.textContent(), 'Partly loaded');
    assert.equal(await page.getByText(PARTIAL, { exact: true }).isVisible(), true);

    await action.click();
    await still('a pending retry');
    assert.equal(await rowStatus.textContent(), 'Loading');
    assert.equal(await action.getAttribute('aria-disabled'), 'true');
    const retries = await readFixture(page, 'retries');
    await action.press('Enter');
    assert.equal(await readFixture(page, 'retries'), retries, 'a pending retry ignores repeated activation');
    const spinner = page.locator(row('slope', '.bpb-layers-spinner')), spin = () => spinner.evaluate(element => getComputedStyle(element).animationName);
    assert.equal(await spinner.isVisible(), true);
    assert.equal(await spin(), 'bpb-layer-spin');
    await page.emulateMedia({ colorScheme: layout.theme, reducedMotion: 'reduce' });
    assert.equal(await spin(), 'none', 'reduced motion stops the spinner');
    await page.emulateMedia({ colorScheme: layout.theme, reducedMotion: 'no-preference' });

    await setSlope(failed);
    await still('a repeated error');
    await action.click();
    await setSlope({});
    await still('success');
    // Success keeps a real action until the user leaves it.
    assert.equal(await action.textContent(), 'Reload');
    assert.equal(await page.getByText('Overlay refreshed.', { exact: true }).isVisible(), true);
    assert.equal(await action.getAttribute('aria-disabled'), 'false');
    assert.equal(await rowStatus.isVisible(), false);
    assert.equal(await page.locator(row('slope', '.bpb-layers-value')).isVisible(), true);
    await page.locator(row('slope', 'input')).focus();
    assert.equal(await action.isVisible(), false);
    await scrollPanelToTop(page);
};

const checkKeyboardToggles = async ({ page, still, show }: Menu) => {
    await show();
    for (const id of ['land', 'sentinel', 'snotel', 'slope']) {
        const toggle = page.locator(row(id, 'input')), disclosure = page.locator(row(id, '.bpb-layers-disclosure'));
        await toggle.focus();
        await toggle.press('Space');
        await still(`toggling ${id} by keyboard`);
        assert.equal(await disclosure.getAttribute('aria-expanded'), 'false', 'a toggle opens no settings');
        await patchStatus(page, 'sentinel', { pending: true });
        assert.equal(await isOn(toggle), true, 'another layer’s feedback keeps focus');
        await still('another layer’s feedback');
    }
    await setEnabled(page, 'slope', true);
    await patchStatus(page, 'sentinel', { pending: false });
};

const checkSlopeStates = async ({ page, read, still, show }: Menu) => {
    await show('slope');
    const slider = page.getByRole('slider', { name: 'Slope angle opacity' });
    await slider.focus();
    await slider.press('Home');
    assert.equal(await slider.inputValue(), '0');
    await slider.press('End');
    assert.equal(await slider.inputValue(), '100');
    // Focusing scrolls a menu taller than the window to the slider.
    const placed = await read();
    for (const status of [{ pending: true, message: 'Loading slope…', retry: true }, { error: true, message: 'Slope is unavailable. Try again.', retry: true }, { message: 'Loaded' }]) {
        await setStatus(page, 'slope', { ...SLOPE_INFO, ...status });
        await still(`“${status.message}”`, placed);
    }
    const before = [await read(), await readBoxes(page, [PANEL])];
    for (const zoom of [7, 8, 10, 11, 7, 11]) {
        await page.evaluate(value => { (window as unknown as LayerWindow).layers.zoom = value; }, zoom);
        await setStatus(page, 'slope', { ...SLOPE_INFO, pending: true, retry: true, message: 'Loading slope shading' });
        assert.equal(await page.locator(row('slope', STATUS)).textContent(), zoom < 11 ? 'Zoom in' : 'Loading');
        assert.equal(await page.locator(row('sentinel', STATUS)).textContent(), zoom < 9 ? 'Zoom in' : '', 'each layer has its own zoom limit');
        assert.equal(await page.locator(`${OPEN_DETAIL} .bpb-layers-retry`).isVisible(), zoom >= 11);
        assert.deepEqual([await read(), await readBoxes(page, [PANEL])], before, `map zoom ${zoom} moves nothing`);
        assert.equal(await isOn(slider), true);
    }
    await setStatus(page, 'slope', { ...SLOPE_INFO, message: 'Loaded' });
    await scrollPanelToTop(page);
};

const checkClosing = async ({ page, layout, trigger, closedTrigger, still, show }: Menu) => {
    const panel = page.locator(PANEL), slider = page.getByRole('slider', { name: 'Slope angle opacity' });
    await slider.press('Escape');
    assert.equal(await panel.isVisible(), false, 'with nothing else to undo, Escape closes the menu');
    assert.equal(await isOn(trigger), true, 'Escape returns to the button');
    await trigger.press('Enter');
    await show();
    assert.equal(await page.evaluate(() => (window as unknown as LayerWindow).layers.state.slope!.enabled), true);
    await page.mouse.click(layout.width - 15, 320);
    assert.equal(await panel.isVisible(), true, 'the menu stays open beside the page');
    const [map] = await readBoxes(page, ['#map']);
    await page.locator('#map').click({ position: { x: map![2]! - 10, y: 10 } });
    assert.equal(await panel.isVisible(), true, 'the menu stays open while the map is used');
    await still('using the map');
    await trigger.click();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await caretTurn(page), 'none');
    assert.deepEqual((await readBoxes(page, [TRIGGER]))[0], closedTrigger, 'closing leaves the button in place');
    await trigger.press('Enter');
    assert.equal(await panel.isVisible(), true);
    assert.equal(await page.locator(OPEN_DETAIL).count(), 0, 'reopening starts with the compact overview');
    await trigger.press('Space');
    assert.equal(await panel.isVisible(), false);
    await trigger.click();
};

const checkCaptures = async ({ page, still, show }: Menu) => {
    await page.locator(row('sentinel', 'input')).check();
    await show('sentinel');
    const capture = page.getByRole('combobox', { name: 'Sentinel-2 capture' });
    for (const id of ['latest', 'older', 'unknown']) {
        await capture.selectOption(id);
        const choice = await capture.evaluate(element => {
            const select = element as HTMLSelectElement, option = select.selectedOptions[0]!;
            return { title: select.title, label: option.textContent, accessible: option.getAttribute('aria-label') };
        });
        assert.match(choice.label, /☁ (?:3%|100%|\?)/);
        assert.match(choice.title, /2026-10-0[567] 18:27 PDT · Clouds (?:3%|100%|unknown)$/);
        assert.equal(choice.title, choice.accessible);
        await still(`the ${id} capture`);
    }
};

const checkStations = async ({ page, read: readMenu, still, show }: Menu) => {
    await show('snotel');
    await setEnabled(page, 'snotel', true);
    await patchStatus(page, 'snotel', { error: true, saved: true, retry: true, count: 3, message: 'Showing loaded locations.' });
    const action = page.getByRole('button', { name: /^(Retry|Reload)$/ }), rowStatus = page.locator(row('snotel', STATUS));
    await action.scrollIntoViewIfNeeded();
    await action.focus();
    const read = async () => ({ action: await action.boundingBox(), panel: await readBoxes(page, [PANEL]), scroll: await panelScroll(page) });
    const before = await read(), placed = await readMenu();
    assert.equal(await rowStatus.textContent(), 'Refresh failed');
    await action.click();
    await still('a pending station refresh', placed);
    assert.deepEqual(await read(), before);
    const retries = await readFixture(page, 'retries');
    await action.press('Enter');
    assert.equal(await readFixture(page, 'retries'), retries, 'a pending refresh ignores repeated activation');
    await patchStatus(page, 'snotel', { pending: false, error: false, saved: false, retry: false, count: 3, message: '3 stations in view.' });
    await still('refreshed stations', placed);
    assert.equal(await action.textContent(), 'Reload');
    assert.deepEqual(await read(), before);
    assert.equal(await isOn(action), true);
    await page.locator(row('snotel', 'input')).focus();
    const focused = await readMenu();
    await patchStatus(page, 'snotel', { count: 0, overflow: true, message: 'More than 50 stations. Zoom in.' });
    await still('too many stations', focused);
    assert.equal(await rowStatus.textContent(), 'Zoom in');
    await patchStatus(page, 'snotel', { overflow: false, message: 'No coverage here.' });
};

const checkCoverage = async ({ page, read }: Menu) => {
    const regional = ['slope', 'land', 'snotel'];
    await page.getByRole('checkbox', { name: 'SNOTEL stations', exact: true }).focus();
    const readAll = async () => [await read(), await readBoxes(page, [PANEL]), await panelScroll(page)], before = await readAll();
    for (const supported of [false, true, false, true]) {
        await page.evaluate(([ids, value]) => {
            const { layers } = window as unknown as LayerWindow;
            layers.coverage = { sentinel: true, ...Object.fromEntries(ids.map(id => [id, value])) };
            for (const id of ids) layers.state[id]!.enabled = false;
            layers.paint();
        }, [regional, supported] as const);
        for (const id of regional) {
            assert.equal(await page.locator(row(id, 'input')).isDisabled(), !supported);
            assert.equal(await page.locator(row(id, 'input')).isChecked(), false, 'returning to coverage never turns a layer on');
            if (!supported) assert.equal(await page.locator(row(id, STATUS)).textContent(), 'No coverage');
        }
        assert.deepEqual(await readAll(), before, 'coverage changes move nothing');
        assert.equal(await isFocused(page, row('snotel', '.bpb-layers-disclosure')), true, 'a disabled toggle hands focus to its own row');
    }
};

const checkStationPopup = async ({ page, layout }: Menu) => {
    const allow = (allowed: boolean) => page.evaluate(value => (window as unknown as LayerWindow).layers.allowConditions(value), allowed);
    await page.evaluate(scale => (window as unknown as LayerWindow).layers.showStationPopup(scale), layout.scale);
    const official = page.getByRole('link', { name: 'View NRCS snow data', exact: true });
    const conditions = page.getByRole('button', { name: 'Show conditions at Paradise SNOTEL station', exact: true });
    await official.focus();
    await allow(true);
    assert.equal(await conditions.isVisible(), true);
    assert.equal(await isOn(official), true, 'a new action leaves focus on the official link');
    await conditions.focus();
    await conditions.press('Enter');
    assert.equal(await readFixture(page, 'selections'), 1);
    await allow(false);
    assert.equal(await conditions.count(), 0, 'an unavailable action is removed');
    assert.equal(await isOn(official), true, 'removing the action returns focus to the official link');
};

const menuCase = (layout: LayerLayout): DomCase => ({
    name: `the Overlays menu keeps its place through every layer state at ${layoutName(layout)}`,
    viewport: { width: layout.width, height: windowHeight(layout.scale) },
    async run(context) {
        await openLayerControl(context, BODY, layout);
        const menu = await openMenu(context.page, layout);
        for (const step of [checkRows, checkDetails, checkOpacityDrag, checkSlopeRecovery, checkKeyboardToggles, checkSlopeStates,
            checkClosing, checkCaptures, checkStations, checkCoverage, checkStationPopup]) await step(menu);
    },
});

export default defineDomSuite({ name: 'layer control menu', cases: layerLayouts([1, 2]).map(menuCase) });
