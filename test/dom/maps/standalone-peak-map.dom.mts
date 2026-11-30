/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { defineDomSuite, type DomContext } from '../../../scripts/dom-tier.mts';
import { fixtureContentType } from '../../../scripts/browser-verification-fixtures.mts';

// The production Svelte, card controllers, settings and map event handlers
// run unchanged. This renderer implements camera/point events on a canvas
// without exercising MapLibre's worker or WebGL.
const renderer = `
export const setWorkerUrl = () => {}, addProtocol = () => {}, removeProtocol = () => {};
export class Marker {
    constructor({ element }) { this.element = element; }
    getElement() { return this.element; }
    setLngLat() { return this; }
    addTo(map) { map.getContainer().append(this.element); return this; }
    remove() { this.element.remove(); }
}
export class Map {
    constructor({ container, center, zoom }) {
        this.container = container; this.center = center; this.zoom = zoom;
        this.canvas = document.createElement('canvas'); this.canvas.tabIndex = 0;
        this.canvas.style.cssText = 'width:100%;height:100%;display:block'; container.append(this.canvas);
        this.events = new globalThis.Map(); this.sources = new globalThis.Map();
        this.touchZoomRotate = this.keyboard = { disableRotation() {} };
        this.setStyle({ sources: {} });
    }
    on(event, fn) { (this.events.get(event) || (this.events.set(event, new Set()), this.events.get(event))).add(fn); }
    off(event, fn) { this.events.get(event)?.delete(fn); }
    emit(event, detail = {}) { this.events.get(event)?.forEach(fn => fn(detail)); }
    setStyle(style) {
        this.sources.clear();
        this.style = { tileManagers: Object.fromEntries(Object.keys(style.sources).map(id => [id,
            { getIds: () => ['tile'], getRenderableIds: () => ['tile'], getSource: () => ({ type: 'raster' }) }])) };
        queueMicrotask(() => { this.emit('style.load'); this.emit('idle'); });
    }
    addSource(id) { this.sources.set(id, { setData() {} }); }
    getSource(id) { return this.sources.get(id); }
    addLayer() {}
    isStyleLoaded() { return true; }
    areTilesLoaded() { return true; }
    getBounds() {
        const [x, y] = this.center;
        return { getWest: () => x - .08, getEast: () => x + .08, getSouth: () => y - .08, getNorth: () => y + .08,
            toArray: () => [[x - .08, y - .08], [x + .08, y + .08]] };
    }
    getCenter() { return { lng: this.center[0], lat: this.center[1] }; }
    getZoom() { return this.zoom; }
    getCanvas() { return this.canvas; }
    getContainer() { return this.container; }
    resize() {}
    unproject([x, y]) { return { lng: this.center[0] + (x - 150) / 10000, lat: this.center[1] - (y - 150) / 10000 }; }
    project([lng, lat]) { return { x: (lng - this.center[0]) * 10000 + 150, y: (this.center[1] - lat) * 10000 + 150 }; }
    jumpTo({ center = this.center, zoom = this.zoom }, options) {
        this.emit('movestart', options); this.center = center; this.zoom = zoom; this.emit('zoom'); this.emit('moveend');
    }
    stop() {}
    remove() { this.canvas.remove(); }
}`;

async function prepare(context: DomContext) {
    const html = await context.built('map/peak-map.html');
    assert.match(html.toString(), /<script type="module" src="peak-map.js">/);
    await context.page.route('https://www.peakbagger.com/dist/**', async route => {
        const file = new URL(route.request().url()).pathname.slice('/dist/'.length);
        const body = file === 'vendor/maplibre-gl.mjs' ? renderer : await context.built(file);
        await route.fulfill({ body, contentType: fixtureContentType(file) });
    });
    await context.page.route('https://styles.maptoolkit.org/**', route => route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: { version: 8, sources: { fake: { type: 'raster', tiles: ['https://tiles.maptoolkit.org/{z}/{x}/{y}.png'] } },
            layers: [{ id: 'tiles', source: 'fake', type: 'raster' }] },
    }));
    await context.page.route('https://tiles.mapterhorn.com/**', route => route.fulfill({ status: 404, body: '' }));
}

export default defineDomSuite({
    name: 'standalone peak map',
    cases: [{
        name: 'only explicit point forecasts request weather and a second point cancels the first',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            const coordinates: string[] = [];
            let releaseFirst = () => {};
            const held = new Promise<void>(resolve => { releaseFirst = resolve; });
            await page.route('https://api.open-meteo.com/v1/forecast?*', async route => {
                const request = new URL(route.request().url());
                assert.equal(request.searchParams.has('elevation'), false);
                coordinates.push(request.searchParams.get('longitude')!);
                if (coordinates.length === 1) await held;
                await route.fulfill({ status: 503, body: '', headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
            });
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load hiking map' }).click();
            const rainier = page.locator('button[data-peak-id="2296"]');
            await rainier.waitFor();
            await page.getByRole('button', { name: 'Zoom out' }).click();
            assert.equal(await rainier.count(), 0);
            await page.getByRole('button', { name: 'Zoom to peaks' }).click();
            await rainier.click();
            await page.getByRole('heading', { name: 'Mount Rainier' }).waitFor();
            const canvas = page.locator('.map-canvas canvas');
            const inspect = (x: number) => canvas.click({ button: 'right', position: { x, y: 150 } });
            const forecast = page.getByRole('button', { name: 'Forecast and archive for this location' });
            try {
                await inspect(150);
                await forecast.waitFor();
                assert.equal(coordinates.length, 0, 'inspection and collapsed cards must make no weather requests');
                const firstRequest = page.waitForRequest('https://api.open-meteo.com/v1/forecast?*');
                await forecast.click();
                await firstRequest;
                await page.locator('.bpb-week-status').filter({ hasText: 'Loading location weather' }).waitFor();
                const location = page.locator('.bpb-week-location-name');
                const firstLocation = await location.textContent();
                await inspect(220);
                await forecast.click();
                assert.notEqual(await location.textContent(), firstLocation, 'The visible weather card still shows the previous point.');
                await page.locator('.bpb-week-status').filter({ hasText: 'weather service is unavailable' }).waitFor();
                releaseFirst();
                assert.equal(coordinates.length, 2);
                assert.notEqual(coordinates[0], coordinates[1], 'the second card must read the second point');
                assert.equal(await page.locator('#bpb-peak-weather').count(), 1);
                assert.equal(await location.textContent(), `46.8517, ${Number(coordinates[1]).toFixed(4)}`);
                await page.getByRole('button', { name: 'Back to summit' }).click();
                await page.getByRole('heading', { name: 'Mount Rainier' }).waitFor();
            } finally { releaseFirst(); }
        },
    }],
});
