/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { FixtureDom } from '../helpers/fixture-dom.mts';
import { rect } from '../helpers/page-types.mts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { publicLandInfo } from '../../src/maps/map-overlay-providers.ts';
import { createMapLayerControl } from '../../src/maps/map-layer-control.ts';
import { readSnowDepthLegend } from '../../src/maps/snow-depth.ts';
import { snowDepthLegend } from '../helpers/snow-depth-fixture.mts';

test('snow controls identify analysis time, preserve refresh focus and hide unavailable work', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document, retries: string[] = [];
    const state = Schema.mapOverlayState({ snow: { enabled: true } });
    const statuses: Record<string, Record<string, unknown>> = { snow: { retry: true, metadataPending: true } };
    const control = createMapLayerControl({ document: doc as unknown as Document, onRetry: id => retries.push(id) }); doc.body.append(control.element);
    const render = (extra?: Record<string, unknown>) => control.render({ state, statuses, ...extra });
    try {
        render(); control.trigger.click(); doc.querySelector('[data-layer="snow"] .bpb-layers-disclosure').click();
        const detail = doc.querySelector('[data-overlay="snow"]'), time = detail.querySelector('.bpb-snow-depth-time'), retry = detail.querySelector('.bpb-layers-retry');
        assert.equal(time.textContent, 'Checking analysis time…'); assert.equal(retry.textContent, 'Refresh');
        statuses.snow = { retry: true, analysisTime: Date.UTC(2026, 9, 30), legendEntries: readSnowDepthLegend(snowDepthLegend()) }; render();
        assert.match(time.textContent, /Latest NOAA analysis.*2026.*UTC/); assert.equal(time.title, '2026-10-30T00:00:00.000Z');
        assert.match(detail.textContent, /0–0.39 in/); assert.match(detail.querySelector('.bpb-layers-legend-item i').style.backgroundImage, /^url\("?data:image\/png;base64,/);
        retry.focus(); statuses.snow.pending = true; render(); retry.click(); assert.deepEqual(retries, []); assert.equal(doc.activeElement, retry);
        statuses.snow.pending = false; statuses.snow.metadataError = true; render();
        assert.match(time.textContent, /^Last known analysis:/); assert.match(detail.textContent, /Depth legend could not be refreshed/);
        assert.equal(doc.activeElement, retry); retry.click(); assert.deepEqual(retries, ['snow']);
        statuses.snow.error = true; statuses.snow.message = 'Snow depth unavailable'; render({ zoom: 7.75 });
        assert.equal(retry.hidden, true); assert.match(detail.textContent, /Zoom in for snow depth/);
        render({ coverage: { snow: false } }); assert.equal(doc.querySelector('[data-layer="snow"] input').disabled, true);
    } finally { control.dispose(); dom.window.close(); }
});

test('overlay schema bounds device-local alpha and fails closed on enablement', () => {
    const state = Schema.mapOverlayState({ sentinel: { enabled: 'true' as unknown as boolean, opacity: NaN }, slope: { enabled: true, opacity: 112 }, land: { opacity: -3 }, snotel: { enabled: true, opacity: 0 } });
    assert.deepEqual(state, { sentinel: { enabled: false, opacity: 100 }, snow: { enabled: false, opacity: 60 }, slope: { enabled: true, opacity: 100 }, land: { enabled: false, opacity: 0 }, snotel: { enabled: true, opacity: 100 }, wildfire: { enabled: false, opacity: 100 }, avalanche: { enabled: false, opacity: 40 }, cell: { enabled: false, opacity: 50 }, strava: { enabled: false, opacity: 60 } });
    assert.deepEqual(Schema.mapOverlayState(state), state);
    assert.equal(Object.hasOwn(Schema.DEFAULTS, 'mapOverlays'), false, 'overlay enablement is not a synced preference');
});

test('overlay geometry retains its document anchor through scrolling and async status paints', () => {
    const dom = new FixtureDom('<body></body>'), win = dom.window, document = win.document;
    const control = createMapLayerControl({ document: document as unknown as Document }); document.body.append(control.element);
    const state = Schema.mapOverlayState({ slope: { enabled: true } });
    const scrollX = 30;
    let scrollY = 500;
    Object.defineProperties(win, {
        scrollX: { configurable: true, get: () => scrollX },
        scrollY: { configurable: true, get: () => scrollY },
    });
    control.position({ left: 20, top: 40, bottom: 440, width: 800, height: 400 });
    assert.equal(control.element.style.top, '550px'); assert.equal(control.element.style.left, '60px');
    scrollY = 580;
    for (const status of [{ pending: true }, { error: true, retry: true }, {}]) {
        control.render({ state, statuses: { slope: status } });
        assert.equal(control.element.style.top, '550px', 'a reply before the scroll handler cannot move the anchor');
        assert.equal(control.element.hidden, false);
    }
    control.position({ left: 20, top: -40, bottom: 360, width: 800, height: 400 });
    assert.equal(control.element.style.top, '550px', 'remeasuring after scroll preserves the document coordinate');
    // Theme changes can introduce body as the positioned containing block.
    document.body.style.position = 'relative';
    document.body.getBoundingClientRect = () => rect({ left: 16 - scrollX, top: 100 - scrollY });
    Object.defineProperty(control.element, 'offsetParent', { configurable: true, get: () => document.body });
    control.render({ state, theme: 'dark' });
    assert.equal(control.element.style.left, '44px'); assert.equal(control.element.style.top, '450px');
    control.dispose(); dom.window.close();
});

test('a zoomed page keeps the Overlays menu on its map and above the provider logo', async () => {
    const css = await readFile(new URL('../../src/maps/map-layers.css', import.meta.url), 'utf8');
    const dom = new FixtureDom('<body style="margin:0"><div id="map" style="width:300px;height:300px"></div></body>'), document = dom.window.document;
    document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
    const map = document.getElementById('map')!, inset = 60;
    for (const zoom of [1, 2]) {
        document.body.style.zoom = String(zoom);
        const control = createMapLayerControl({ document: document as unknown as Document, getFooterInset: () => inset * zoom });
        document.body.append(control.element); control.render({ state: Schema.mapOverlayState() });
        control.position(map.getBoundingClientRect()); control.trigger.click();
        const area = map.getBoundingClientRect(), trigger = control.trigger.getBoundingClientRect(), menu = control.element.querySelector('.bpb-layers-panel')!.getBoundingClientRect();
        assert.ok(Math.abs(trigger.left - area.left - 10 * zoom) <= 1 && Math.abs(trigger.top - area.top - 10 * zoom) <= 1, `the button keeps its corner at ${zoom}: ${JSON.stringify(trigger)}`);
        assert.ok(menu.height > 40 * zoom && menu.bottom <= area.bottom - inset * zoom, `the menu ends above the logo at ${zoom}: ${JSON.stringify({ area, menu })}`);
        control.dispose();
    }
    dom.window.close();
});

test('compact Overlays control separates collapse, enablement and settings', () => {
    const dom = new FixtureDom('<body></body>'), document = dom.window.document;
    const changes: [string, boolean][] = [], opacity: [string, number][] = [];
    const control = createMapLayerControl({ document: document as unknown as Document, onToggle: (...args) => changes.push(args), onOpacity: (...args) => opacity.push(args) });
    document.body.append(control.element);
    const state = Schema.mapOverlayState({ slope: { enabled: true, opacity: 60 } });
    const model = { state };
    control.render(model);
    assert.equal(control.trigger.textContent, 'Overlays');
    assert.equal(control.trigger.getAttribute('aria-label'), 'Overlays, 1 active');
    const panel = document.querySelector('.bpb-layers-panel'), well = document.querySelector('[data-layer="slope"]').closest('.bpb-layers-item')!.querySelector('.bpb-layers-details'), open = () => document.querySelectorAll('.bpb-layers-detail:not([hidden])').length;
    assert.equal(panel.hidden, true);
    control.trigger.click(); assert.equal(panel.hidden, false); assert.equal(well.hidden, true);
    const row = (id: string) => document.querySelector(`[data-layer='${id}']`);
    row('land').querySelector('input').click(); assert.deepEqual(changes, [['land', true]]); assert.equal(open(), 0, 'turning a layer on opens no settings');
    row('slope').querySelector('.bpb-layers-disclosure').click(); assert.equal(well.hidden, false);
    assert.equal(open(), 1);
    const slider = document.querySelector('input[aria-label="Slope angle opacity"]');
    slider.value = '43'; slider.dispatchEvent(new dom.window.Event('input')); assert.deepEqual(opacity, [['slope', 43]]);
    slider.focus(); control.render({ ...model, statuses: { slope: { pending: true, message: 'Loading slope…' } } });
    assert.equal(document.activeElement, slider, 'async status preserves the active slider');
    row('sentinel').querySelector('.bpb-layers-disclosure').click(); assert.equal(open(), 2);
    assert.equal(slider.closest('section')!.hidden, false, 'opening one layer leaves another open, so no row jumps');
    control.trigger.click(); assert.equal(panel.hidden, true); assert.equal(state.slope.enabled, true);
    control.trigger.click(); assert.equal(well.hidden, true, 'reopen is the compact overview');
    assert.equal(panel.querySelector('[aria-label="Base map"]'), null, 'basemap stays outside the overlay menu');
    const escape = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    control.trigger.dispatchEvent(escape); assert.equal(panel.hidden, true); assert.equal(escape.defaultPrevented, true, 'the page does not also act on this Escape');
    control.dispose(); assert.equal(document.querySelector('.bpb-map-layers'), null); dom.window.close();
});

test('settings stay with their own row through toggles and async updates', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document;
    const state = Schema.mapOverlayState({ slope: { enabled: true } }); let statuses: Record<string, Record<string, unknown>> = {};
    const control = createMapLayerControl({ document: doc as unknown as Document, onToggle(id, enabled) { state[id].enabled = enabled; control.render({ state, statuses }); } });
    doc.body.append(control.element); control.render({ state, statuses }); control.trigger.click();
    doc.querySelector('[data-layer="slope"] .bpb-layers-disclosure').click();
    const selected = (...names: string[]) => assert.deepEqual([...doc.querySelectorAll('.bpb-layers-detail:not([hidden])')].map(detail => detail.getAttribute('aria-label')), names.map(name => `${name} settings`));
    doc.querySelector('[data-layer="land"] input').click(); selected('Slope angle');
    assert.equal(doc.querySelector('[data-layer="slope"]').nextElementSibling!.nextElementSibling!.querySelector('.bpb-layers-detail').getAttribute('aria-label'), 'Slope angle settings', 'settings open directly under their row');
    doc.querySelector('[data-layer="slope"] .bpb-layers-disclosure').click(); doc.querySelector('[data-layer="land"] .bpb-layers-disclosure').click(); selected('Public lands');
    assert.equal(state.slope.enabled, true, 'multiple overlays stay enabled independently');
    const land = doc.querySelector('[data-layer="land"]');
    assert.equal(land.dataset.selected, 'true'); assert.equal(land.querySelector('.bpb-layers-disclosure').getAttribute('aria-expanded'), 'true');
    const slider = doc.querySelector('[aria-label="Public lands opacity"]'); slider.focus();
    statuses = { slope: { pending: true, message: 'Loading slope…' } }; control.render({ state, statuses }); selected('Public lands');
    assert.equal(doc.activeElement, slider, 'an unrelated provider reply cannot steal the selected detail or focus');
    land.querySelector('input').click(); selected('Public lands'); assert.equal(slider.disabled, true, 'turning a layer off keeps its own disabled settings visible');
    doc.querySelector('[data-layer="snotel"] input').click(); selected('Public lands');
    assert.equal(land.dataset.selected, 'true');
    control.trigger.click(); control.trigger.click(); assert.equal(doc.querySelector('.bpb-layers-details').hidden, true, 'reopening still starts compact');
    control.dispose(); dom.window.close();
});

test('opacity summaries name the property and sliders explain their direction', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document;
    const control = createMapLayerControl({ document: doc as unknown as Document }); doc.body.append(control.element);
    control.render({ state: Schema.mapOverlayState({ land: { opacity: 35 } }) }); control.trigger.click();
    for (const id of ['sentinel', 'slope', 'land']) assert.equal(doc.querySelector(`[data-layer="${id}"] .bpb-layers-value-label`)?.textContent, 'Opacity');
    assert.equal(doc.querySelector('[data-layer="snotel"] .bpb-layers-value-label').hidden, true, 'station counts are not called opacity');
    assert.equal(doc.querySelector('[data-layer="land"] .bpb-layers-value').hidden, true, 'an overlay that is off shows no value');
    doc.querySelector('[data-layer="land"] .bpb-layers-disclosure').click();
    assert.equal(doc.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-opacity-line')?.textContent, 'Opacity35%');
    assert.equal(doc.querySelector('[aria-label="Public lands opacity"]').getAttribute('aria-valuetext'), '35 percent opacity');
    control.dispose(); dom.window.close();
});

test('the overlay name toggles visibility while its separate chevron only adjusts settings', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document, toggles: [string, boolean][] = [];
    const state = Schema.mapOverlayState(); let coverage: Record<string, boolean> = {};
    const control = createMapLayerControl({ document: doc as unknown as Document, onToggle(id, enabled) {
        toggles.push([id, enabled]); state[id].enabled = enabled; control.render({ state, coverage });
    } }); doc.body.append(control.element); control.render({ state, coverage }); control.trigger.click();
    const row = doc.querySelector('[data-layer="land"]');
    try {
        row.querySelector('.bpb-layers-row-name').click();
        assert.deepEqual(toggles, [['land', true]], 'clicking the name activates its checkbox exactly once');
        row.querySelector('.bpb-layers-disclosure').click(); row.querySelector('.bpb-layers-disclosure').click();
        assert.equal(state.land.enabled, true, 'settings never change visibility'); assert.equal(toggles.length, 1);
        assert.equal(row.querySelector('.bpb-layers-disclosure').contains(row.querySelector('.bpb-layers-row-name')), false, 'the primary toggle and settings are separate targets');
        row.querySelector('.bpb-layers-row-name').click(); assert.deepEqual(toggles.at(-1), ['land', false]);
        coverage = { land: false }; control.render({ state, coverage });
        row.querySelector('.bpb-layers-row-name').click(); assert.equal(toggles.length, 2, 'an unavailable label cannot activate the disabled overlay');
        row.querySelector('.bpb-layers-disclosure').click();
        assert.match(doc.querySelector('.bpb-layers-detail:not([hidden])').textContent, /No coverage here/);
    } finally { control.dispose(); dom.window.close(); }
});

test('opacity and provider updates preserve unchanged legend content', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document;
    const control = createMapLayerControl({ document: doc as unknown as Document }); doc.body.append(control.element);
    const state = Schema.mapOverlayState({ slope: { enabled: true } });
    const statuses = { slope: { legend: 'Ground slope', legendEntries: [{ label: '30–35°', color: '#f09730' }] } };
    try {
        control.render({ state, statuses }); control.trigger.click(); doc.querySelector('[data-layer="slope"] .bpb-layers-disclosure').click();
        const legend = doc.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-legend');
        const swatch = legend.firstElementChild, caption = doc.querySelector('[data-overlay="slope"] .bpb-layers-legend-caption');
        const observer = new dom.window.MutationObserver(() => {}); observer.observe(legend, { childList: true }); observer.observe(caption, { childList: true });
        for (let opacity = 30; opacity <= 60; opacity++) {
            state.slope.opacity = opacity; control.render({ state, statuses: { slope: { ...statuses.slope, pending: opacity < 60 } } });
        }
        assert.equal(legend.firstElementChild, swatch, 'dragging opacity must not rebuild swatches');
        assert.equal(caption.textContent, 'Ground slope');
        assert.equal(observer.takeRecords().length, 0, 'unrelated status changes do not replace legend nodes');
        control.render({ state, statuses: { slope: { legend: 'Updated coverage', legendEntries: [] } } });
        assert.equal(legend.childElementCount, 0); assert.equal(caption.textContent, 'Updated coverage', 'actual legend changes still render');
        observer.disconnect();
    } finally { control.dispose(); dom.window.close(); }
});

test('layer rows explain loading, failure and access without hiding controls or stale off-state warnings', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document, retries: string[] = [];
    const control = createMapLayerControl({ document: doc as unknown as Document, onRetry: id => retries.push(id) }); doc.body.append(control.element);
    const state = Schema.mapOverlayState({ land: { enabled: true } });
    const render = (status: Record<string, unknown>) => control.render({ state, statuses: { land: status } });
    render({ pending: true, message: 'Loading public lands' }); control.trigger.click(); doc.querySelector('[data-layer="land"] .bpb-layers-disclosure').click();
    const row = doc.querySelector('[data-layer="land"]'), button = row.querySelector('.bpb-layers-disclosure');
    assert.equal(row.querySelector('.bpb-layers-row-status')?.textContent, 'Loading');
    assert.equal(button.getAttribute('aria-busy'), 'true'); assert.equal(button.disabled, false, 'settings remain available during loading');
    render({ error: true, retry: true, message: 'Some tiles could not load.' });
    assert.equal(row.querySelector('.bpb-layers-row-status').textContent, 'Couldn’t load');
    const retry = doc.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-retry'); retry.focus(); retry.click(); assert.deepEqual(retries, ['land']);
    render({ pending: true, retry: true, message: 'Loading public lands' }); retry.click(); assert.deepEqual(retries, ['land']);
    assert.equal(doc.activeElement, retry, 'retry retains focus while its request is pending');
    render({ permission: true, error: true, retry: true, message: 'Allow BC parcel maps.' });
    assert.equal(row.querySelector('.bpb-layers-row-status').textContent, 'Needs access');
    assert.equal(doc.querySelector('.bpb-layers-indicator').dataset.kind, 'active', 'waiting for the user is not a failure');
    state.land.enabled = false; render({ error: true, retry: true, message: 'Previous failure' });
    assert.equal(row.dataset.status, ''); assert.equal(row.querySelector('.bpb-layers-row-status').hidden, true);
    assert.equal(doc.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-feedback').textContent.includes('Previous failure'), false);
    state.land.enabled = true; render({}); assert.equal(row.querySelector('.bpb-layers-value').hidden, false);
    assert.equal(row.querySelector('.bpb-layers-value').textContent, 'Opacity25%');
    control.dispose(); dom.window.close();
});
test('successful recovery keeps a focused action anchored as Reload until the user leaves it', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document, requests: string[] = [];
    const control = createMapLayerControl({ document: doc as unknown as Document, onRetry: id => requests.push(id) }); doc.body.append(control.element);
    const state = Schema.mapOverlayState({ slope: { enabled: true } });
    const render = (status: Record<string, unknown>) => control.render({ state, statuses: { slope: status } });
    render({ error: true, retry: true }); control.trigger.click(); doc.querySelector('[data-layer="slope"] .bpb-layers-disclosure').click();
    const action = doc.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-retry'); action.focus(); action.click();
    render({ pending: true, retry: true }); action.click(); assert.equal(requests.length, 1);
    render({}); assert.equal(action.hidden, false); assert.equal(action.textContent, 'Reload'); assert.equal(doc.activeElement, action);
    assert.equal(doc.querySelector('.bpb-layers-feedback[data-kind="success"] span').textContent, 'Overlay refreshed.');
    action.click(); assert.equal(requests.length, 2, 'Reload is an actual refresh action rather than a clickable-looking success label');
    render({ pending: true, retry: true }); assert.equal(action.textContent, 'Reload');
    render({}); doc.querySelector('[aria-label="Slope angle opacity"]').focus(); assert.equal(action.hidden, true);
    control.dispose(); dom.window.close();
});

test('Overlays stays expanded through outside interaction and only its button collapses it', () => {
    const dom = new FixtureDom('<body><button id="outside">Map action</button></body>'), document = dom.window.document;
    const control = createMapLayerControl({ document: document as unknown as Document }); document.body.append(control.element);
    control.trigger.click(); document.querySelector('[data-layer="slope"] .bpb-layers-disclosure').click();
    const outside = document.getElementById('outside'); outside.focus();
    outside.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })); outside.click();
    assert.equal(control.isOpen(), true, 'outside clicks preserve the open menu');
    const escape = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    outside.dispatchEvent(escape); assert.equal(escape.defaultPrevented, false);
    assert.equal(control.isOpen(), true); assert.equal(document.activeElement, outside, 'focus stays with the external action');
    control.render({ state: Schema.mapOverlayState() });
    assert.equal(document.querySelector('[data-overlay="slope"]').hidden, false, 'the open settings stay open');
    control.trigger.click(); assert.equal(control.isOpen(), false);
    control.trigger.click(); assert.equal(control.isOpen(), true);
    control.dispose(); dom.window.close();
});

test('Overlays includes a decorative caret beside its accessible disclosure state', () => {
    const dom = new FixtureDom('<body></body>'), control = createMapLayerControl({ document: dom.window.document as unknown as Document });
    const caret = control.trigger.querySelector('.bpb-layers-caret')!;
    assert.ok(caret, 'a visible caret indicates that Overlays is collapsible');
    assert.equal(caret.getAttribute('aria-hidden'), 'true');
    assert.equal(control.trigger.getAttribute('aria-expanded'), 'false');
    control.trigger.click(); assert.equal(control.trigger.getAttribute('aria-expanded'), 'true');
    control.trigger.click(); assert.equal(control.trigger.getAttribute('aria-expanded'), 'false');
    control.dispose(); dom.window.close();
});

test('Sentinel capture choices retain cloud labels and full selected metadata', () => {
    const dom = new FixtureDom('<body></body>'), selections: string[] = [];
    const control = createMapLayerControl({ document: dom.window.document as unknown as Document, onCapture: value => selections.push(value) });
    dom.window.document.body.append(control.element);
    const captures = [
        { id: 'latest', label: 'Latest · 10-07 18:27 · ☁ 3%', title: 'Latest · 2026-10-07 18:27 PDT · Clouds 3%' },
        { id: 'older', label: '2026-10-06 18:27 · ☁ 100%', title: '2026-10-06 18:27 PDT · Clouds 100%' },
        { id: 'unknown', label: '2026-10-05 18:27 · ☁ ?', title: '2026-10-05 18:27 PDT · Clouds unknown' },
    ];
    const model = { state: Schema.mapOverlayState({ sentinel: { enabled: true } }), statuses: { sentinel: { capture: 'latest', captures } } };
    control.render(model); control.trigger.click(); dom.window.document.querySelector('[data-layer="sentinel"] .bpb-layers-disclosure').click();
    const picker = dom.window.document.querySelector('[aria-label="Sentinel-2 capture"]');
    assert.deepEqual(Array.from(picker.options, option => option.textContent), captures.map(choice => choice.label));
    assert.equal(picker.title, captures[0].title, 'the compact closed picker exposes the full date and clouds');
    for (const choice of captures) {
        picker.value = choice.id; picker.dispatchEvent(new dom.window.Event('change'));
        assert.equal(selections.at(-1), choice.id);
        assert.equal(picker.title, choice.title, 'metadata updates immediately, before an asynchronous renderer reply');
        assert.equal(picker.selectedOptions[0].getAttribute('aria-label'), choice.title);
    }
    control.render({ ...model, statuses: { sentinel: { ...model.statuses.sentinel, capture: 'older' } } });
    assert.equal(picker.title, captures[1].title, 'renderer updates retain the same full metadata');
    control.dispose(); dom.window.close();
});

test('Public lands details offer official camping guidance without enlarging the overview', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document;
    const control = createMapLayerControl({ document: doc as unknown as Document }); doc.body.append(control.element);
    control.trigger.click();
    const guidance = doc.querySelector('a[href="https://www.blm.gov/programs/recreation/camping"]');
    assert.ok(guidance, 'BLM ownership is not a camping-permission map');
    assert.equal(guidance.textContent, 'Check camping rules');
    assert.equal(guidance.getAttribute('aria-label'), 'BLM camping rules');
    assert.equal(guidance.closest('section')!.hidden, true, 'guidance stays in the collapsed detail');
    doc.querySelector('[data-layer="land"] .bpb-layers-disclosure').click();
    assert.equal(guidance.closest('section')!.hidden, false);
    assert.equal(guidance.target, '_blank');
    assert.equal(guidance.rel, 'noopener noreferrer');
    doc.querySelector('[data-layer="land"] .bpb-layers-disclosure').click();
    assert.equal(guidance.closest('section')!.hidden, true);
    control.dispose(); dom.window.close();
});

test('partly loaded slope shading is described separately from an unavailable layer', () => {
    const dom = new FixtureDom('<body></body>'), document = dom.window.document;
    const control = createMapLayerControl({ document: document as unknown as Document }); document.body.append(control.element);
    control.render({ state: Schema.mapOverlayState({ slope: { enabled: true } }), statuses: { slope: {
        error: true, partial: true, retry: true, message: 'Some slope tiles couldn’t load. Available shading is still shown.',
    } } });
    control.trigger.click(); document.querySelector('[data-layer="slope"] .bpb-layers-disclosure').click();
    assert.equal(document.querySelector('[data-layer="slope"] .bpb-layers-row-status').textContent, 'Partly loaded');
    assert.match(document.querySelector('.bpb-layers-detail:not([hidden])').textContent, /Available shading is still shown/);
    control.dispose(); dom.window.close();
});
test('a failed tile does not hide progress while neighboring tiles are still recovering', () => {
    const dom = new FixtureDom('<body></body>'), document = dom.window.document;
    const control = createMapLayerControl({ document: document as unknown as Document }); document.body.append(control.element);
    control.render({ state: Schema.mapOverlayState({ land: { enabled: true } }), statuses: { land: { pending: true, error: true, partial: true, retry: true } } });
    control.trigger.click(); document.querySelector('[data-layer="land"] .bpb-layers-disclosure').click();
    assert.equal(document.querySelector('[data-layer="land"] .bpb-layers-row-status').textContent, 'Loading');
    assert.equal(document.querySelector('[data-layer="land"] .bpb-layers-disclosure').getAttribute('aria-busy'), 'true');
    control.dispose(); dom.window.close();
});

test('zoomed-out rasters request a closer view instead of showing stale errors, loading or Retry', () => {
    const dom = new FixtureDom('<body></body>'), document = dom.window.document;
    const control = createMapLayerControl({ document: document as unknown as Document }); document.body.append(control.element); control.trigger.click();
    for (const id of ['slope', 'land']) {
        const state = Schema.mapOverlayState({ [id]: { enabled: true } });
        const statuses = { [id]: { pending: true, error: true, retry: true, message: 'Loading map tiles' } };
        control.render({ state, statuses, zoom: id === 'slope' ? 10 : 7 }); document.querySelector(`[data-layer="${id}"] .bpb-layers-disclosure`).click();
        assert.equal(document.querySelector(`[data-layer="${id}"] .bpb-layers-row-status`).textContent, 'Zoom in');
        assert.match(document.querySelector('.bpb-layers-detail:not([hidden])').textContent, /Zoom in for/);
        assert.equal(document.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-retry').hidden, true);
        assert.equal(control.trigger.getAttribute('aria-label'), 'Overlays, 1 active', 'a zoom requirement is not a provider failure');
        control.render({ state, statuses, zoom: id === 'slope' ? 11 : 8 });
        assert.equal(document.querySelector(`[data-layer="${id}"] .bpb-layers-row-status`).textContent, 'Loading');
        assert.equal(document.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-retry').hidden, false);
        document.querySelector(`[data-layer="${id}"] .bpb-layers-disclosure`).click();
    }
    control.dispose(); dom.window.close();
});

test('Sentinel uses its catalog zoom limit instead of reporting an unattempted search failure', () => {
    const dom = new FixtureDom('<body></body>'), document = dom.window.document;
    const control = createMapLayerControl({ document: document as unknown as Document }); document.body.append(control.element);
    control.trigger.click(); document.querySelector('[data-layer="sentinel"] .bpb-layers-disclosure').click();
    const state = Schema.mapOverlayState({ sentinel: { enabled: true } });
    const statuses = { sentinel: { error: true, captureError: true, retry: true, message: 'Zoom in to load Sentinel-2 imagery.' } };
    control.render({ state, statuses, zoom: 8.75 });
    assert.equal(document.querySelector('[data-layer="sentinel"] .bpb-layers-row-status').textContent, 'Zoom in');
    assert.equal(document.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-retry').hidden, true);
    control.render({ state, statuses, zoom: 9 });
    assert.equal(document.querySelector('[data-layer="sentinel"] .bpb-layers-row-status').textContent, 'Search failed', 'actual catalog failures remain visible at a supported zoom');
    control.dispose(); dom.window.close();
});

test('unavailable regional overlays stay explained, unfocusable as toggles and immune to recovery clicks', () => {
    const dom = new FixtureDom('<body></body>'), document = dom.window.document, changes: [string, boolean][] = [], retries: string[] = [];
    const control = createMapLayerControl({ document: document as unknown as Document, onToggle: (...args) => changes.push(args), onRetry: id => retries.push(id) });
    document.body.append(control.element); control.trigger.click();
    const state = Schema.mapOverlayState({ land: { enabled: true } }), statuses = { land: { error: true, retry: true } };
    const checkbox = document.querySelector('[data-layer="land"] input'), disclosure = document.querySelector('[data-layer="land"] .bpb-layers-disclosure');
    control.render({ state, statuses }); checkbox.focus();
    control.render({ state, statuses, coverage: { land: false } });
    assert.equal(checkbox.disabled, true); assert.equal(checkbox.checked, false);
    assert.equal(document.activeElement, disclosure, 'focus stays on the same row when its toggle becomes unavailable');
    assert.equal(document.querySelector('[data-layer="land"] .bpb-layers-row-status').textContent, 'No coverage');
    disclosure.click();
    const detail = document.querySelector('.bpb-layers-detail:not([hidden])');
    assert.match(detail.textContent, /No coverage here/);
    assert.equal(detail.querySelector('input[type="range"]').disabled, true);
    assert.equal(detail.querySelector('button').hidden, true);
    checkbox.click(); detail.querySelector('button').click(); assert.deepEqual(changes, []); assert.deepEqual(retries, []);
    control.render({ state: Schema.mapOverlayState(), coverage: { land: true } });
    assert.equal(checkbox.disabled, false); assert.equal(checkbox.checked, false);
    control.dispose(); dom.window.close();
});

test('Canadian land guidance keeps focus through permission states and Allow cannot replay a tile retry', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document, retries: string[] = [];
    const control = createMapLayerControl({ document: doc as unknown as Document, onRetry: id => retries.push(id) }); doc.body.append(control.element);
    const state = Schema.mapOverlayState({ land: { enabled: true } });
    const statuses = { land: { guidanceKeys: ['bc', 'ab', 'https://evil.example/'], permission: true, retry: true, message: 'Allow BC parcel maps.' } };
    control.render({ state, statuses }); control.trigger.click(); doc.querySelector('[data-layer="land"] .bpb-layers-disclosure').click();
    const links = [...doc.querySelectorAll('.bpb-layers-guidance')];
    assert.deepEqual(links.map(link => link.textContent), ['BC Crown land rules', 'Alberta camping rules']);
    links[0].focus(); control.render({ state, statuses: { land: { ...statuses.land, pending: true } } });
    assert.equal(doc.activeElement, links[0], 'status updates preserve the focused official guidance link');
    const action = doc.querySelector('[data-bpb-bc-permission="true"]');
    assert.equal(action.textContent, 'Allow'); assert.equal(action.getAttribute('aria-label'), 'Allow BC land maps');
    action.click(); assert.deepEqual(retries, [], 'the trusted isolated click owns permission requests');
    assert.equal(action.getAttribute('aria-disabled'), 'true');
    control.render({ state, statuses: { land: { ...statuses.land, permission: false, error: true } } });
    assert.equal(action.textContent, 'Retry'); action.click(); assert.deepEqual(retries, ['land']);
    control.dispose(); dom.window.close();
});


test('land checkboxes support mixed selection, Only, empty selection and regional categories without losing focus', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document;
    let landTypes: string[] = Schema.mapLandTypes(), region: number[] | null = null, status: Record<string, unknown> = {};
    const state = Schema.mapOverlayState({ land: { enabled: true } });
    const paint = () => control.render({ state, landTypes, statuses: { land: { ...publicLandInfo(region), ...status } } });
    const control = createMapLayerControl({ document: doc as unknown as Document, onLandTypes(value) { landTypes = Schema.mapLandTypes(value); paint(); } });
    doc.body.append(control.element); paint(); control.trigger.click(); doc.querySelector('[data-layer="land"] .bpb-layers-disclosure').click();
    const all = doc.querySelector('[aria-label="All land types"]');
    assert.equal(all.checked, true);
    const usfs = doc.querySelector('[aria-label="USFS land"]'); usfs.focus(); usfs.click();
    assert.equal(all.indeterminate, true); assert.equal(all.checked, false);
    assert.equal(doc.activeElement, usfs); assert.equal(landTypes.includes('USFS'), false);
    const only = doc.querySelector('[aria-label="Show only BLM land"]'); only.focus(); only.click();
    assert.deepEqual(landTypes, ['BLM']); assert.equal(doc.activeElement, only);
    for (const next of [{ pending: true }, { error: true, retry: true }, {}]) {
        status = next; paint(); assert.equal(doc.activeElement, only, 'provider replies cannot replace a focused type action');
    }
    all.click(); assert.equal(all.checked, true); assert.equal(all.indeterminate, false);
    all.click(); assert.deepEqual(landTypes, []); assert.match(doc.querySelector('[data-overlay="land"] .bpb-layers-feedback').textContent, /Select a land type/);
    assert.equal(doc.querySelector('[data-overlay="land"] .bpb-layers-retry').hidden, true);
    region = [-125, 53, -124, 54]; paint();
    assert.deepEqual([...doc.querySelectorAll('[data-land-type]')].map(item => item.dataset.landType), ['CROWN', 'FED', 'AGENCY', 'LOC', 'FIRST_NATIONS']);
    all.click(); assert.equal((landTypes as string[]).includes('BLM'), false, 'select all applies to the visible region');
    region = null; paint(); assert.equal(all.indeterminate, true, 'shared federal/local choices persist across borders');
    state.land.enabled = false; paint();
    assert.ok([...doc.querySelectorAll('[data-overlay="land"] :is(.bpb-layers-land-types input, .bpb-layers-land-only)')].every(input => input.disabled));
    control.dispose(); dom.window.close();
});

test('cell carriers toggle independently, keep focus through every state and stay distinct from no coverage', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document;
    let carriers: string[] = Schema.mapCarriers(), status: Record<string, unknown> = {}, coverage: Record<string, boolean> | undefined;
    const state = Schema.mapOverlayState({ cell: { enabled: true } });
    const paint = () => control.render({ state, carriers, statuses: { cell: status }, coverage, zoom: 10 });
    const control = createMapLayerControl({ document: doc as unknown as Document, onCarriers(value) { carriers = value; paint(); } });
    doc.body.append(control.element); paint(); control.trigger.click(); doc.querySelector('[data-layer="cell"] .bpb-layers-disclosure').click();
    const detail = doc.querySelector('[data-overlay="cell"]'), row = () => doc.querySelector('[data-layer="cell"] .bpb-layers-summary').textContent;
    const box = (id: string) => detail.querySelector(`[data-carrier="${id}"] input`), feedback = () => detail.querySelector('.bpb-layers-feedback span').textContent;
    assert.match(row(), /3 carriers/); assert.equal(feedback(), 'Clear areas have no reported LTE.');
    box('tmo').focus(); box('tmo').click(); assert.deepEqual(carriers, ['att', 'vzw']); assert.match(row(), /2 carriers/); assert.equal(doc.activeElement, box('tmo'));
    const only = detail.querySelector('[aria-label="Only Verizon"]'); only.focus(); only.click();
    assert.deepEqual(carriers, ['vzw']); assert.match(row(), /Verizon/);
    for (const next of [{ pending: true, message: 'Loading coverage…' }, { error: true, retry: true, message: 'Coverage didn’t load.' }, {}]) {
        status = next; paint(); assert.equal(doc.activeElement, only); assert.equal(feedback(), next.message ?? 'Clear areas have no reported LTE.');
        assert.equal(detail.querySelector('.bpb-cell-note').textContent, '4G LTE, 2021. Carrier estimates for outdoors. Real signal may differ.', 'the caveat never gives way to a status');
    }
    status = { error: true, partial: true, retry: true }; paint(); assert.match(row(), /Partly loaded/);
    box('vzw').click(); assert.deepEqual(carriers, []); assert.match(row(), /No carriers/); assert.equal(feedback(), 'Choose a carrier to show coverage.');
    assert.equal(detail.querySelector('.bpb-layers-retry').hidden, true); assert.equal(state.cell.enabled, true);
    box('att').click(); assert.deepEqual(carriers, ['att']);
    box('att').focus(); coverage = { cell: false }; paint(); assert.match(row(), /US only/); assert.match(feedback(), /doesn’t cover this area/);
    assert.equal(detail.querySelector('fieldset').disabled, true); assert.equal(doc.activeElement, doc.querySelector('[data-layer="cell"] .bpb-layers-disclosure'));
    control.dispose(); dom.window.close();
});

test('sports work like land types: groups, single sports, Only and a limit that keeps focus', () => {
    const dom = new FixtureDom('<body></body>'), doc = dom.window.document;
    let sports: string[] = ['run'], status: Record<string, unknown> = {}, allowed = true;
    const state = Schema.mapOverlayState({ strava: { enabled: true } });
    const paint = () => control.render({ state, stravaSports: sports, layersOff: allowed ? [] : ['strava'], statuses: { strava: status } });
    const control = createMapLayerControl({ document: doc as unknown as Document, onStravaSports(value) { sports = value; paint(); } });
    doc.body.append(control.element); paint(); control.trigger.click(); doc.querySelector('[data-layer="strava"] .bpb-layers-disclosure').click();
    const find = (name: string) => doc.querySelector(`[data-overlay="strava"] [aria-label="${name}"]`);
    const said = () => doc.querySelector('[data-overlay="strava"] .bpb-layers-feedback > span').textContent!, count = () => doc.querySelector('.bpb-sports-head span').textContent!;
    const described = (box: { getAttribute(name: string): string | null }) => box.getAttribute('aria-describedby')!.split(' ').map(id => doc.getElementById(id)!.textContent).join(' ');
    try {
        assert.match(said(), /Dark lines are quiet/); assert.equal(count(), '1 on, up to 6');
        const foot = find('Foot'), arrow = find('Show foot sports'), hike = find('Hike');
        assert.equal(hike.closest('.bpb-sports-list')!.hidden, true); arrow.focus(); arrow.click();
        assert.equal(hike.closest('.bpb-sports-list')!.hidden, false); assert.equal(arrow.getAttribute('aria-expanded'), 'true');
        assert.equal(arrow.getAttribute('aria-label'), 'Hide foot sports'); assert.equal(find('All foot sports').checked, true);
        hike.focus(); hike.click();
        assert.deepEqual(sports, ['sport_Hike']); assert.equal(doc.activeElement, hike); assert.equal(foot.checked, false); assert.equal(foot.indeterminate, true);
        assert.match(foot.closest('.bpb-layers-land-type')!.textContent!, /1 picked/);
        foot.click(); assert.deepEqual(sports, ['run']); assert.equal(foot.indeterminate, false); assert.equal(foot.checked, true);
        for (const name of ['Hike', 'Trail run', 'Run', 'Walk', 'Winter', 'Cycling']) find(name).click();
        assert.equal(count(), '6 on, up to 6'); assert.match(said(), /Up to 6 at once/);
        const water = find('Water'); water.focus(); water.click();
        assert.equal(water.getAttribute('aria-disabled'), 'true'); assert.equal(water.checked, false); assert.equal(sports.length, 6);
        assert.equal(doc.activeElement, water); assert.match(described(water), /Up to 6 at once/);
        status = { pending: true, message: 'Loading Strava activity…' }; paint(); assert.match(described(water), /Up to 6 at once/, 'the reason does not depend on what else is said'); status = {}; paint();
        assert.equal(find('Backcountry ski').getAttribute('aria-disabled'), 'false', 'a swap inside a group is no extra set');
        const only = find('Show only winter sports'); only.focus(); only.click(); assert.deepEqual(sports, ['winter']); assert.equal(doc.activeElement, only);
        status = { error: true, partial: true, retry: true, message: 'Some winter activity couldn’t load. The rest is still shown.', failedSports: ['winter'] }; paint();
        assert.equal(only.hidden, true); assert.equal(doc.activeElement, find('Winter'), 'focus stays on the row that failed');
        assert.match(find('Winter').closest('.bpb-layers-land-type')!.textContent!, /Didn’t load/);
        assert.match(described(find('Winter')), /Didn’t load/); status = {};
        sports = []; paint(); assert.equal(said(), 'Select a sport.'); assert.equal(doc.querySelector('.bpb-layers-indicator').textContent, '');
        state.strava.enabled = false; paint(); assert.ok([...doc.querySelectorAll('.bpb-sports input, .bpb-sports .bpb-layers-land-only')].every(input => input.disabled));
        assert.equal(arrow.disabled, false, 'the sports can still be looked through');
        find('Winter').focus(); allowed = false; arrow.focus(); paint();
        assert.equal(doc.querySelector('[data-layer="strava"]').closest('.bpb-layers-item')!.hidden, true); assert.equal(doc.querySelector('[data-overlay="strava"]').hidden, true); assert.equal(doc.activeElement, control.trigger);
    } finally { control.dispose(); dom.window.close(); }
});

test('wildfire details omit raster opacity and preserve open source-link focus on report updates', () => {
    const dom = new FixtureDom('<body></body>'), document = dom.window.document;
    const control = createMapLayerControl({ document: document as unknown as Document }); document.body.append(control.element);
    const state = Schema.mapOverlayState({ wildfire: { enabled: true } });
    const fire = { id: 'nifc:incident:1', name: '<img src=x> Long Mountain Fire', incidentUpdated: Date.UTC(2026, 9, 24), perimeterObserved: null, perimeterEdited: null, acres: 12, contained: null, hasPerimeter: false };
    const model = { state, statuses: { wildfire: { count: 1, fires: [fire], retry: true } } };
    try {
        control.render(model); control.trigger.click(); document.querySelector('[data-layer="wildfire"] .bpb-layers-disclosure').click();
        assert.equal(document.querySelector('[aria-label="Wildfires opacity"]'), null);
        const detail = document.querySelector<HTMLDetailsElement>('.bpb-fire-list details'), source = detail.querySelector('a')!; detail.open = true; source.focus();
        control.render({ ...model, statuses: { wildfire: { count: 1, fires: [{ ...fire, incidentUpdated: Date.UTC(2026, 9, 25) }], retry: true } } });
        assert.equal(document.activeElement, source); assert.equal(detail.open, true); assert.equal(source.isConnected, true);
        assert.equal(document.querySelector('.bpb-fire-list img'), null);
        control.render({ ...model, statuses: { wildfire: { count: 0, fires: [], retry: true } } });
        assert.equal(document.activeElement, document.querySelector('[data-layer="wildfire"] .bpb-layers-disclosure'));
    } finally { control.dispose(); dom.window.close(); }
});
