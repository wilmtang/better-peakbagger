/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Right-clicking the map lists a reading for each shown layer. Provider replies
// and elevation are stubbed; the last case drives the shipped bundle on a real
// Leaflet map, so passing components cannot hide a broken registration.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { defineDomSuite, type DomCase, type DomContext } from '../../../scripts/dom-tier.mts';
import { snowMapDem, snowMapDocument } from '../../../scripts/verify-snow-map-fixture.mts';
import { slopePng, steepTerrain } from '../../helpers/slope-png.mts';
import { bundleFixtureScript } from '../source-module.mts';

type InspectionWindow = Window & { inspection: { finishElevation(): void; toggleSnow(): void; dispose(): void } };
const LEGEND = JSON.parse(await readFile(new URL('../../fixtures/maps/snow-depth-legend.json', import.meta.url), 'utf8')) as {
    layers: { layerId: number; legend: { imageData: string }[] }[];
};
const MENU = '#bpb-peak-weather-menu';
const HTML = `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/dist/css/map-layers.css"><link rel="stylesheet" href="/dist/css/experimental-mark.css"><style>
    body{margin:12px;font:14px Arial}h1,h2{margin:8px 0}#map{height:460px;background:linear-gradient(125deg,#cdd8ba,#b9d5e0);position:relative}
    html[data-bpb-theme=dark]{background:#202522;color:#eee}button{font:inherit}
    </style><h1>Dynamic Map</h1><div id="map" tabindex="0" aria-label="Map"></div><h2>Following native content</h2>
    <section id="bpb-peak-weather" data-bpb-map-weather="ready"></section>`;
const SCRIPT = `
    import { createMapLocationMenu } from './src/maps/map-location-menu.ts';
    import { createMapLayerControl } from './src/maps/map-layer-control.ts';
    import { settingsSchema } from './src/settings/settings-schema.ts';
    import { readSnowDepthLegend, SNOW_DEPTH_LEGEND } from './src/maps/snow-depth.ts';
    const state = settingsSchema.mapOverlayState({ snow: { enabled: true }, land: { enabled: true }, slope: { enabled: true } });
    const model = { state, landTypes: settingsSchema.mapLandTypes(), theme: document.documentElement.dataset.bpbTheme, zoom: 12,
        statuses: { snow: { legend: SNOW_DEPTH_LEGEND, analysisTime: Date.UTC(2026, 10, 1), legendEntries: readSnowDepthLegend(${JSON.stringify(LEGEND)}) } } };
    const target = document.getElementById('map'), control = createMapLayerControl({ document });
    document.body.append(control.element);
    const paint = () => { control.render(model); control.position(target.getBoundingClientRect()); };
    paint();
    let finish = () => {};
    const menu = createMapLocationMenu({ window, client: { lookup: () => new Promise(resolve => { finish = () => resolve(1610); }), clear() {} } });
    const open = event => {
        event.preventDefault();
        const box = target.getBoundingClientRect();
        menu.show({ latitude: 46.85, longitude: -121.76, x: box.right - 16, y: box.bottom - 16 }, target);
    };
    target.addEventListener('contextmenu', open);
    target.addEventListener('keydown', event => { if (event.key === 'F10' && event.shiftKey) open(event); });
    window.inspection = { finishElevation: () => finish(), toggleSnow: () => { state.snow.enabled = !state.snow.enabled; paint(); },
        dispose: () => { menu.dispose(); control.dispose(); } };
`;

/** Snow, public land and slope replies, held or failed on demand. */
const routeProviders = async (page: Page) => {
    const provider = { fail: false, requests: 0, release: () => {}, hold() { pending = new Promise(resolve => { provider.release = resolve; }); } };
    let pending: Promise<void> = Promise.resolve();
    await page.route(/^https:\/\/(mapservices\.weather\.noaa\.gov|edits\.nationalmap\.gov|elevation\.nationalmap\.gov)\//, async route => {
        provider.requests++;
        await pending;
        const url = new URL(route.request().url());
        const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
        if (url.pathname.endsWith('/legend')) return json(LEGEND);
        if (url.searchParams.get('outFields') === 'idp_validtime') return json({ features: [{ attributes: { idp_validtime: Date.UTC(2026, 10, 1) } }] });
        if (/export(?:Image)?$/.test(url.pathname)) return route.fulfill({ contentType: 'image/png',
            body: Buffer.from(LEGEND.layers.find(layer => layer.layerId === 3)!.legend[1]!.imageData, 'base64') });
        if (provider.fail) return route.fulfill({ status: 503, body: '' });
        if (url.hostname.startsWith('mapservices')) return json({ results: [{ layerId: 3, attributes: { 'Classify.Class value': '4' } }] });
        if (url.hostname.startsWith('edits')) return json({ features: [{ attributes: { Own_Type: 'FED', Mang_Name: 'USFS', Unit_Nm: 'National forest' } }] });
        return json({ value: '32.4' });
    });
    return provider;
};
const waitForReading = (page: Page, layer: string, text: string) => page.waitForFunction(([selector, expected]) =>
    document.querySelector(selector!)?.textContent === expected, [`${MENU} [data-layer="${layer}"] dd`, text]);
const readGeometry = (page: Page) => page.evaluate(selector => {
    const box = (element: Element) => { const r = element.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
    const menu = document.querySelector(selector)!;
    return { menu: box(menu), rows: [...menu.querySelectorAll('.bpb-map-location-layer')].map(box), action: box(menu.querySelector('button')!),
        surroundings: [...document.querySelectorAll('h1,#map,h2')].map(box), scroll: [scrollX, scrollY] };
}, MENU);
const nudgeMenu = (page: Page, pixels: number) => page.locator(MENU).evaluate((element, by) => {
    element.style.top = `${parseFloat(element.style.top) + by}px`;
}, pixels);

/** Snow legend samples stay square, beside a complete one-line label. */
const checkLegend = async (page: Page, scale: number) => {
    await page.locator('.bpb-layers-trigger').click();
    await page.locator('[data-layer="snow"] .bpb-layers-disclosure').click();
    const samples = await page.locator('[data-overlay="snow"] .bpb-layers-legend-item').evaluateAll(items => items.map(item => {
        const swatch = item.querySelector('i')!, r = swatch.getBoundingClientRect(), box = item.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(item);
        text.setStartAfter(swatch);
        const label = text.getBoundingClientRect();
        return { width: r.width, height: r.height, column: box.left, gap: label.left - r.right, lines: text.getClientRects().length,
            offCenter: Math.abs(r.top + r.height / 2 - label.top - label.height / 2), fits: label.right <= box.right + 1 };
    }));
    assert.equal(samples.length, 12);
    for (const sample of samples) {
        assert.ok(Math.abs(sample.width - 18) <= 1 && Math.abs(sample.height - 18) <= 1, `snow legend needs 18px square swatches: ${JSON.stringify(sample)}`);
        assert.ok(sample.gap >= 6 && sample.offCenter <= 1 && sample.lines === 1 && sample.fits, `snow depth range must fit beside its swatch: ${JSON.stringify(sample)}`);
    }
    assert.equal(new Set(samples.map(sample => sample.column)).size, scale === 1 ? 2 : 1, 'enlarged text uses one column to keep every range readable');
};

const readingsCase = (width: number, theme: 'light' | 'dark'): DomCase => ({
    name: `layer readings keep the popup still through replies, errors and retry at ${width}px ${theme}`,
    viewport: { width, height: 900 },
    async run(context) {
        const { page } = context, provider = await routeProviders(page), script = await bundleFixtureScript(SCRIPT);
        await context.route('/inspection.aspx', HTML);
        for (const scale of [1, 2]) {
            await context.open('/inspection.aspx');
            await page.evaluate(value => { document.documentElement.dataset.bpbTheme = value; }, theme);
            await page.addScriptTag({ content: script });
            await page.addStyleTag({ content: `${MENU},.bpb-map-layers{font-size:${13 * scale}px}
                ${MENU} :is(.bpb-map-location-label,.bpb-map-location-alternative,.bpb-weather-menu-coordinates,.bpb-map-location-weather,.bpb-map-location-layer){font-size:${12 * scale}px}
                ${MENU} .bpb-map-location-value{font-size:${18 * scale}px}
                ${MENU} .bpb-map-location-source{font-size:${11 * scale}px}` });
            const menu = page.locator(MENU), requestsBefore = provider.requests;

            provider.hold();
            await page.locator('#map').click({ button: 'right', position: { x: 150, y: 150 } });
            await page.waitForFunction(() => document.querySelectorAll('.bpb-map-location-layer').length === 3);
            const pending = await readGeometry(page);
            const size = await menu.evaluate(element => ({ height: element.getBoundingClientRect().height, viewport: innerHeight,
                alternative: element.querySelector('.bpb-map-location-alternative')!.getBoundingClientRect().width }));
            assert.ok(size.alternative >= 60, 'secondary elevation must not wrap one digit per line');
            assert.ok(size.height < size.viewport - 32, 'the popup must stay compact enough to reveal the forecast action');
            await page.evaluate(() => (window as unknown as InspectionWindow).inspection.finishElevation());
            provider.release();
            await waitForReading(page, 'snow', '9.8–20 in');
            await waitForReading(page, 'land', 'USFS');
            assert.deepEqual(await readGeometry(page), pending, 'replies must not move the popup, its action, the page or the scroll position');
            // The comparison above must be able to fail.
            await nudgeMenu(page, 5);
            assert.notDeepEqual(await readGeometry(page), pending, 'the geometry comparison must detect a shifted popup');
            await nudgeMenu(page, -5);
            assert.equal(await menu.evaluate(element => element.scrollWidth <= element.clientWidth), true, 'no horizontal clipping');

            // Keyboard dismissal, an error and a retry keep the same rows.
            await page.keyboard.press('Escape');
            await page.locator('#map').focus();
            provider.fail = true;
            provider.hold();
            await page.keyboard.press('Shift+F10');
            const beforeError = await readGeometry(page);
            provider.release();
            await page.waitForFunction(() => [...document.querySelectorAll('.bpb-map-location-layer dd')].every(element => element.textContent === 'Unavailable'));
            assert.deepEqual(await readGeometry(page), beforeError, 'errors must preserve geometry');
            await page.keyboard.press('Escape');
            provider.fail = false;
            await page.keyboard.press('Shift+F10');
            await waitForReading(page, 'land', 'USFS');
            await page.evaluate(() => (window as unknown as InspectionWindow).inspection.toggleSnow());
            assert.equal(await menu.evaluate(element => (element as HTMLElement).hidden), true, 'changing layers closes the open point');
            await page.evaluate(() => (window as unknown as InspectionWindow).inspection.toggleSnow());
            assert.ok(provider.requests - requestsBefore >= 9, 'each opening asks all three providers');

            await checkLegend(page, scale);
            await page.evaluate(() => (window as unknown as InspectionWindow).inspection.dispose());
        }
    },
});

const leafletCase: DomCase = {
    name: 'the shipped map layers bundle reads every shown layer at a Leaflet point',
    viewport: { width: 1280, height: 900 },
    async run(context: DomContext) {
        const { page } = context;
        await routeProviders(page);
        await page.route('https://tiles.mapterhorn.com/**', route => route.fulfill({ contentType: 'image/webp', body: snowMapDem }));
        const terrain = slopePng(steepTerrain());
        await page.route('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', route => route.fulfill({
            headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: terrain }));
        await context.route('/map/MasterMap.aspx', await snowMapDocument());
        await context.open('/map/MasterMap.aspx?t=A&d=2296');
        await page.evaluate(() => (window as unknown as { mapsPlaceholder: { setZoom(zoom: number, options: { animate: false }): void } })
            .mapsPlaceholder.setZoom(12, { animate: false }));
        await page.addStyleTag({ content: (await context.built('css/map-layers.css')).toString('utf8') });
        // Answer the bundle's preferences request, as the content script would.
        await page.evaluate(() => window.addEventListener('message', ({ source, data }) => {
            if (source !== window || data?.__bpbMapLayers !== true || data.dir !== 'toCS' || data.type !== 'preferences') return;
            window.postMessage({ __bpbMapLayers: true, dir: 'toPage', type: 'preferences', settings: {}, snotelAllowed: false }, location.origin);
        }));
        await context.inject('content/map-layers.js');
        const trigger = page.locator('.bpb-layers-trigger');
        await trigger.click();
        for (const id of ['snow', 'slope', 'land']) await page.locator(`[data-layer="${id}"] input`).check();
        await page.waitForFunction(() => document.querySelector('.bpb-snow-depth-time')?.textContent?.includes('2026'));
        await trigger.click();
        await page.locator('#map').click({ button: 'right', position: { x: 600, y: 350 } });
        await waitForReading(page, 'snow', '9.8–20 in');
        await waitForReading(page, 'land', 'USFS');
        await waitForReading(page, 'slope', '≈ 32.4°');
        await page.keyboard.press('Escape');
    },
};

export default defineDomSuite({ name: 'layer inspection',
    cases: [...[1280, 375].flatMap(width => (['light', 'dark'] as const).map(theme => readingsCase(width, theme))), leafletCase] });
