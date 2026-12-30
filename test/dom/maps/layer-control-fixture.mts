/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Overlays menu on a plain page, with every layer's state held by the page
// so a suite can put the menu in any provider state. Nothing is requested.

import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { DomContext } from '../../../scripts/dom-tier.mts';
import { SLOPE_BANDS, SLOPE_LEGEND } from '../../../src/maps/map-overlay-providers.ts';
import { bundleFixtureScript } from '../source-module.mts';

export interface LayerFixture {
    state: Record<string, { enabled: boolean; opacity: number }>;
    statuses: Record<string, Record<string, unknown>>;
    coverage?: Record<string, boolean>;
    zoom: number;
    toggles: number;
    retries: number;
    selections: number;
    control: { render(view: object): void; position(map: DOMRect): void };
    paint(): void;
    showStationPopup(scale: number): void;
    allowConditions(allowed: boolean): void;
}
export type LayerWindow = Window & { layers: LayerFixture };

const SCRIPT = `
    import { createMapLayerControl } from './src/maps/map-layer-control.ts';
    import { publicLandInfo } from './src/maps/map-overlay-providers.ts';
    import { settingsSchema as schema } from './src/settings/settings-schema.ts';
    import { snotelPopup, updateSnotelPopupAction } from './src/snow/snotel-map-marker.ts';
    let landTypes = schema.mapLandTypes(), carriers = schema.mapCarriers();
    const state = schema.mapOverlayState({ slope: { enabled: true, opacity: 60 } });
    const statuses = {
        sentinel: { capture: 'latest', message: 'Coverage 100% · Clouds 3%', captures: [
            { id: 'latest', label: 'Latest · 10-07 18:27 · ☁ 3%', title: 'Latest · 2026-10-07 18:27 PDT · Clouds 3%' },
            { id: 'older', label: '2026-10-06 18:27 · ☁ 100%', title: '2026-10-06 18:27 PDT · Clouds 100%' },
            { id: 'unknown', label: '2026-10-05 18:27 · ☁ ?', title: '2026-10-05 18:27 PDT · Clouds unknown' }] },
        land: publicLandInfo(null),
        snotel: { legend: 'NRCS active stations in the visible map. Station observations may differ from route conditions.' },
    };
    const control = createMapLayerControl({ document,
        onToggle(id, enabled) { fixture.toggles++; state[id].enabled = enabled; fixture.paint(); },
        onOpacity(id, opacity) { state[id].opacity = opacity; fixture.paint(); },
        onCarriers(value) { carriers = value; fixture.paint(); },
        onLandTypes(value) { landTypes = schema.mapLandTypes(value); fixture.paint(); },
        onCapture(value) {
            const status = statuses.sentinel;
            status.capture = value;
            status.message = 'Coverage 100% · Clouds ' + status.captures.find(choice => choice.id === value).title.split(' · Clouds ')[1];
            fixture.paint();
        },
        onRetry(id) {
            fixture.retries++;
            statuses[id] = { ...statuses[id], pending: true, error: false, retry: true, message: id === 'snotel' ? 'Loading stations' : 'Loading map tiles' };
            fixture.paint();
        },
    });
    const fixture = window.layers = { state, statuses, coverage: undefined, zoom: 17, toggles: 0, retries: 0, selections: 0, control,
        paint() {
            const theme = matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light';
            control.render({ state, landTypes, carriers, statuses, theme, coverage: fixture.coverage, zoom: fixture.zoom, slopeSource: 'aws',
                slopeSettingsUrl: 'https://options.better-peakbagger.test/options/options.html#map-chart-map' });
            control.element.dataset.theme = theme;
            control.position(document.querySelector('#map').getBoundingClientRect());
        },
        showStationPopup(scale) {
            control.dispose();
            const station = { id: '679:WA:SNTL', name: 'Paradise SNOTEL station', latitude: 46.78, longitude: -121.74, elevation: 1570 };
            const popup = snotelPopup(document, station);
            popup.style.fontSize = 13 * scale + 'px';
            document.body.append(popup);
            fixture.allowConditions = allowed => updateSnotelPopupAction(popup, station, allowed ? () => { fixture.selections++; } : undefined);
        },
    };
    document.body.append(control.element);
    fixture.paint();
`;

export type Theme = 'light' | 'dark';
export interface LayerLayout { width: number; theme: Theme; scale: number }
export const layerLayouts = (scales: number[]): LayerLayout[] => [736, 320].flatMap(width =>
    (['light', 'dark'] as const).flatMap(theme => scales.map(scale => ({ width, theme, scale }))));
export const layoutName = ({ width, theme, scale }: LayerLayout) => `${width}px ${theme} ${scale}x text`;

/** `beforeControl` runs once the page is open and before the menu is built. */
export const openLayerControl = async (context: DomContext, body: string, { theme, scale }: LayerLayout,
    beforeControl?: (page: Page) => Promise<void>) => {
    const { page } = context;
    await page.emulateMedia({ colorScheme: theme });
    await context.route('/fixture/layer-control.html', `<!doctype html><link rel="stylesheet" href="/dist/css/map-layers.css"><link rel="stylesheet" href="/dist/css/experimental-mark.css">${body}`);
    await context.open('/fixture/layer-control.html');
    await beforeControl?.(page);
    await page.addScriptTag({ content: await bundleFixtureScript(SCRIPT) });
    await page.locator('.bpb-map-layers').evaluate((element, size) => { (element as HTMLElement).style.fontSize = `${size}px`; }, 13 * scale);
};

/** What the slope provider reports about its bands. */
export const SLOPE_INFO = {
    legendEntries: SLOPE_BANDS.map(band => ({ label: band.to > 90 ? `≥${band.from}°` : `${band.from}–${band.to}°`, color: `rgb(${band.color.join(',')})` })),
    legend: SLOPE_LEGEND,
};

export const paint = (page: Page) => page.evaluate(() => (window as unknown as LayerWindow).layers.paint());
export const setStatus = (page: Page, layer: string, status: object) => page.evaluate(([id, next]) => {
    const { layers } = window as unknown as LayerWindow;
    layers.statuses[id] = next as Record<string, unknown>;
    layers.paint();
}, [layer, status] as const);
export const patchStatus = (page: Page, layer: string, patch: object) => page.evaluate(([id, next]) => {
    const { layers } = window as unknown as LayerWindow;
    layers.statuses[id] = { ...layers.statuses[id], ...next };
    layers.paint();
}, [layer, patch] as const);
export const setEnabled = (page: Page, layer: string, enabled: boolean) => page.evaluate(([id, value]) => {
    const { layers } = window as unknown as LayerWindow;
    layers.state[id]!.enabled = value;
    layers.paint();
}, [layer, enabled] as const);
export const readFixture = (page: Page, key: 'toggles' | 'retries' | 'selections') =>
    page.evaluate(name => (window as unknown as LayerWindow).layers[name], key);

export const isFocused = (page: Page, selector: string) => page.locator(selector).evaluate(element => element === document.activeElement);
export const readBoxes = (page: Page, selectors: readonly string[]) => page.evaluate(targets => targets.map(selector => {
    const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
    return [x, y, width, height];
}), selectors);
export const assertBoxesWithin = (before: number[][], after: number[][], label: string) => before.forEach((box, index) => box.forEach((value, axis) =>
    assert.ok(Math.abs(value - after[index]![axis]!) <= 1, `${label} moved box ${index}: ${JSON.stringify({ before, after })}`)));
