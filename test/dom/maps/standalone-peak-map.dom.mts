/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import type { Locator } from 'playwright';
import { defineDomSuite, type DomCase, type DomContext } from '../../../scripts/dom-tier.mts';
import { terrainCache } from '../../../src/terrain/terrain-cache.ts';
import { avalancheReply } from '../../../scripts/verify-avalanche-layer.mts';
import { cellCarrierOf } from '../../helpers/cell-tiles.mts';
import { CELL_CARRIERS } from '../../../src/maps/cell-coverage.ts';
import { slopePng, steepTerrain } from '../../helpers/slope-png.mts';
import { snowDepthCatalogue, snowDepthLegend } from '../../helpers/snow-depth-fixture.mts';
import { syntheticDemWebp, coneDemWebp, wallDemWebp } from '../../../scripts/terrain-dem-fixture.mts';
import { fixtureContentType, waitForCondition } from '../../../scripts/browser-verification-fixtures.mts';
import { LIVE_AREAS_DB, LIVE_AREAS_VERSION } from '../../../src/maps/standalone/peak-map-live-store.ts';
import { LIVE_PEAKS_CANCEL, LIVE_PEAKS_REQUEST, livePeakBoxes, type LivePeakReply, type LivePeakViewport } from '../../../src/maps/standalone/peak-map-markers.ts';
import type { PlaceRequest } from '../../../src/maps/standalone/place-search-online.ts';
import { validSearchEndpoint } from '../../../src/maps/standalone/place-search-model.ts';

declare global {
    interface Window {
        bpbMarkerFixture(message: object, offlineVisible: boolean, resetElapsed?: number): Promise<unknown>;
        bpbDeadlineFixture: { retries: boolean[]; crossedDuringBusy: boolean };
        bpbLocation: {
            calls(): number;
            resolve(call: number, latitude: number, longitude: number): void;
            reject(call: number, code: number): void;
            permission(state: PermissionState): void;
        };
        bpbReleaseMapFrames(): void;
        bpbReleaseMapSettings(): void;
        bpbLandFixture(action: 'permission' | 'tile'): Promise<unknown>;
        bpbStravaFixture(action: 'permission' | 'tile', detail?: unknown): Promise<unknown>;
    }
}

// Use the shipped MapLibre bundle on the HTTPS fixture. Provider routes
// inject deterministic imagery and keep the browser renderer real.
async function prepare(context: DomContext, fixture = false, endpoint?: string) {
    const mock = fixture ? stripTypeScriptTypes(await readFile(new URL('./standalone-map-renderer-fixture.ts', import.meta.url), 'utf8')) : null;
    const html = await context.built('map/peak-map.html');
    assert.match(html.toString(), /vendor\/maplibre-gl\.css/);
    assert.doesNotMatch(html.toString(), /leaflet/i);
    await context.page.route('https://www.peakbagger.com/dist/**', async route => {
        const file = new URL(route.request().url()).pathname.slice('/dist/'.length);
        const body = mock && file === 'vendor/maplibre-gl.mjs' ? mock
            : endpoint && file === 'map/peak-map.html'
                ? html.toString().replace('name="bpb-place-search-endpoint" content=""', 'name="bpb-place-search-endpoint" content="' + endpoint + '"')
                : await context.built(file);
        await route.fulfill({ body, contentType: fixtureContentType(file) });
    });
    const tile = await readFile(new URL('../../../scripts/showcase/terrain-basemap-tile.png', import.meta.url));
    await context.page.route('https://services.arcgisonline.com/**', route => route.fulfill({
        headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: tile,
    }));
    await context.page.route('https://a.tile.opentopomap.org/**', route => route.fulfill({
        headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: tile,
    }));
    await context.page.route('https://tiles.mapterhorn.com/**', route => route.fulfill({ status: 404, body: '' }));
}

const pointForecast = (fixture: boolean): DomCase => ({
    name: 'only explicit point forecasts request weather and a second point cancels the first',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context, fixture);
        const coordinates: { lat: number; lon: number }[] = [];
        let releaseFirst = () => {};
        const held = new Promise<void>(resolve => { releaseFirst = resolve; });
        await page.route('https://api.open-meteo.com/v1/forecast?*', async route => {
            const request = new URL(route.request().url());
            assert.equal(request.searchParams.has('elevation'), false);
            coordinates.push({ lat: Number(request.searchParams.get('latitude')), lon: Number(request.searchParams.get('longitude')) });
            if (coordinates.length === 1) await held;
            await route.fulfill({ status: 503, body: '', headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        const rainier = page.locator('button[data-peak-id="2296"]');
        await rainier.waitFor();
        await page.getByRole('button', { name: 'Zoom out' }).click();
        await page.getByText('Zoom in to see mapped peaks.', { exact: true }).waitFor();
        assert.equal(await rainier.count(), 0);
        // The action leaves once peaks appear; keyboard focus stays on the list.
        await page.getByRole('button', { name: 'Zoom to peaks' }).press('Enter');
        await rainier.waitFor();
        await waitForCondition(() => page.evaluate(() => document.activeElement?.id === 'peaks-in-view-heading'),
            { description: 'focus on the peaks heading after Zoom to peaks' });
        await rainier.click();
        await page.getByRole('heading', { name: 'Mount Rainier' }).waitFor();
        if (!fixture) {
            // A summit opened from the list stays marked below the dot
            // threshold, as one chosen from search does.
            await page.getByRole('button', { name: 'Zoom out' }).click();
            await page.locator('.map-mark--place[data-summit=true][data-place-key="peak-2296"]').waitFor();
            await page.locator('.map-mark--summit').filter({ hasText: 'Mount Rainier' }).waitFor();
            assert.equal(await page.locator('.map-peak-dot').count(), 0);
            await page.getByRole('button', { name: 'Zoom in' }).click();
            await page.locator('.map-peak-dot[data-peak-id="2296"][data-selected=true]').waitFor();
            assert.equal(await page.locator('.map-mark--place').count(), 0);
        }
        const canvas = page.locator('canvas.maplibregl-canvas');
        const inspect = (x: number) => canvas.click({ button: 'right', position: { x, y: 150 } });
        const forecast = page.getByRole('button', { name: 'Weather forecast and archive' });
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
            assert.notEqual(coordinates[0].lon, coordinates[1].lon, 'the second card must read the second point');
            assert.equal(await page.locator('#bpb-peak-weather').count(), 1);
            assert.equal(await location.textContent(), `${coordinates[1].lat.toFixed(4)}, ${coordinates[1].lon.toFixed(4)}`);
            await page.getByRole('button', { name: 'Back to summit' }).click();
            await page.getByRole('heading', { name: 'Mount Rainier' }).waitFor();
        } finally { releaseFirst(); }
    },
});

const denyWebGl = (context: DomContext) => context.page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value(this: HTMLCanvasElement, kind: string, options?: unknown) {
            return kind === 'webgl2' ? null : Reflect.apply(getContext, this, [kind, options]);
        },
    });
});

// The device time zone picks the start summit with no request: the card names
// it before Load map, and the local peak list centres on it after.
const zoneStartCase = (timezoneId: string, summit: string, id: number): DomCase => ({
    name: `the ${timezoneId} time zone starts the map at ${summit} without a request`,
    viewport: { width: 390, height: 790 },
    timezoneId,
    async run(context) {
        const { page } = context;
        await prepare(context);
        await denyWebGl(context);
        const requests: string[] = [];
        page.on('request', request => {
            if (!request.url().startsWith('https://www.peakbagger.com/dist/')) requests.push(request.url());
        });
        await context.open('/dist/map/peak-map.html');
        assert.equal(await page.locator('.map-start-card h2').textContent(), summit);
        assert.doesNotMatch(await page.locator('.map-start-card').innerText(), /°/, 'a zone start is named, with no coordinate line');
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.getByText(/requires WebGL 2/).waitFor();
        await page.getByRole('button', { name: 'Peaks near this location' }).click();
        await page.locator(`button[data-peak-id="${id}"]`).click();
        await page.getByRole('heading', { name: summit, exact: true }).waitFor();
        assert.deepEqual(requests, []);
    },
});

// After a search the narrow map area shrinks below the rail; the top-anchored
// card must keep Load map inside it, with the search panel open or closed,
// and at 200% text within reach by scrolling the start overlay.
const startCardFits = (enlarged: boolean): DomCase => ({
    name: `the start card keeps Load map inside the narrow map area after a search${enlarged ? ' at 200% text' : ''}`,
    viewport: { width: 390, height: 790 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await context.open('/dist/map/peak-map.html');
        if (enlarged) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        const load = page.getByRole('button', { name: 'Load map' });
        // Keep the 2 px focus outline and its 2 px offset inside the scroller.
        const focusInset = enlarged ? 4 : 0;
        const inside = async (stage: string) => {
            // At 200% text the card can outgrow the shrunk map area; the
            // overlay scrolls, so Load map must still be reachable there.
            await waitForCondition(() => load.evaluate((button, scroll) => {
                if (scroll) button.scrollIntoView({ block: 'nearest' });
                const area = document.getElementById('bpb-map-viewport')!.getBoundingClientRect();
                const box = button.getBoundingClientRect();
                const visible = button.closest('.map-start')!.getBoundingClientRect();
                return {
                    topInset: box.top - Math.max(area.top, visible.top),
                    bottomInset: Math.min(area.bottom, visible.bottom) - box.bottom,
                    height: box.height,
                };
            }, enlarged), {
                description: `Load map inside the map area ${stage}`,
                isReady: ({ topInset, bottomInset, height }) => height > 0 && topInset >= focusInset && bottomInset >= focusInset,
            });
        };
        await inside('before a search');
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        await page.getByRole('combobox', { name: 'Search places or coordinates' }).fill('Mount Everest');
        await page.getByRole('option', { name: /^Mount Everest Mountain/ }).click();
        await page.locator('.map-start-card h2', { hasText: 'Start at Mount Everest' }).waitFor();
        await inside('with the search details open');
        await page.getByRole('button', { name: 'Back to results' }).click();
        await inside('with the search results open');
        await page.getByRole('button', { name: 'Done with search' }).click();
        await inside('after the search');
        // A coordinate adds a line to the card and closes search by itself.
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        await page.getByRole('combobox', { name: 'Search places or coordinates' }).fill('46.85, -121.76');
        await page.getByRole('option', { name: /^Go to coordinates/ }).click();
        await page.locator('.map-start-card h2', { hasText: 'Custom starting point' }).waitFor();
        await inside('after a coordinate');
    },
});

// Use my location. Load map keeps its rectangle through every card change, and
// nothing leaves the page before Load map.
const elbert = { latitude: 39.117778, longitude: -106.445278 };
// Vertical only: opening or closing search panels re-centres the card across.
const loadMapBox = async (context: DomContext) => {
    const box = await context.page.getByRole('button', { name: 'Load map' }).boundingBox();
    return box && { top: box.y, height: box.height };
};
const outsideRequests = (context: DomContext) => {
    const requests: string[] = [];
    context.page.on('request', request => {
        if (!request.url().startsWith('https://www.peakbagger.com/dist/')) requests.push(request.url());
    });
    return requests;
};
const peaksNearStart = async (context: DomContext) => {
    await context.page.getByRole('button', { name: 'Load map' }).click();
    await context.page.getByText(/requires WebGL 2/).waitFor();
    await context.page.getByRole('button', { name: 'Peaks near this location' }).click();
};

const realLocation: DomCase = {
    name: 'use my location reads the browser fix once, starts near it and hands focus to Load map',
    viewport: { width: 390, height: 790 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await denyWebGl(context);
        await page.context().setGeolocation(elbert);
        const requests = outsideRequests(context);
        await context.open('/dist/map/peak-map.html');
        const before = await loadMapBox(context);
        // Allowed only now, as the prompt would: the card keeps waiting for a click.
        await page.context().grantPermissions(['geolocation'], { origin: 'https://www.peakbagger.com' });
        assert.equal(await page.locator('.map-start-card h2').textContent(), 'Mount Rainier');
        await page.getByRole('button', { name: 'Use my location' }).press('Enter');
        await page.getByText('Starting near your location').waitFor();
        assert.equal(await page.locator('.map-start-card h2').textContent(), 'Near your location');
        assert.doesNotMatch(await page.locator('.map-start-card').innerText(), /°/, 'the start is an area, never coordinates');
        assert.equal(await page.getByRole('button', { name: 'Use my location' }).count(), 0);
        await waitForCondition(() => page.evaluate(() => document.activeElement?.textContent === 'Load map'),
            { description: 'focus on Load map after the fix' });
        assert.deepEqual(await loadMapBox(context), before);
        assert.deepEqual(requests, []);
        await peaksNearStart(context);
        await page.locator('button[data-peak-id="5736"]').waitFor();
        assert.deepEqual(requests, []);
    },
};

// Stubbed geolocation and permission, to hold a read open and order its answer.
// A location callback runs synchronously inside the stub, and the page renders
// within a frame: two frames later, anything the callback would change has.
const afterRender = (page: DomContext['page']) => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
const rememberedBasemap = (page: DomContext['page']) => page.evaluate(async () => {
    const { bpbSettings } = await chrome.storage.sync.get('bpbSettings') as { bpbSettings?: { mapLastLayer?: string } };
    return bpbSettings?.mapLastLayer;
});

const stubLocation = (context: DomContext, initial: PermissionState | null, available = true) => context.page.addInitScript(
    ([permission, supported]) => {
        const calls: { success: PositionCallback; failure: PositionErrorCallback }[] = [];
        const listeners = new Set<EventListener>();
        const status = { state: permission ?? 'prompt', addEventListener: (_: string, listener: EventListener) => listeners.add(listener),
            removeEventListener: (_: string, listener: EventListener) => listeners.delete(listener) };
        window.bpbLocation = {
            calls: () => calls.length,
            resolve: (call, latitude, longitude) => calls[call]!.success({ coords: { latitude, longitude, accuracy: 3 }, timestamp: Date.now() } as GeolocationPosition),
            reject: (call, code) => calls[call]!.failure({ code, message: '' } as GeolocationPositionError),
            permission(state) { status.state = state; for (const listener of listeners) listener(new Event('change')); },
        };
        Object.defineProperty(navigator, 'geolocation', { configurable: true, value: supported
            ? { getCurrentPosition: (success: PositionCallback, failure: PositionErrorCallback) => calls.push({ success, failure }) } : undefined });
        if (permission) Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => status } });
    }, [initial, available] as const);

const locationTiming: DomCase = {
    name: 'a location read retries after a failure and is dropped by a later choice or Load map',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await denyWebGl(context);
        await stubLocation(context, 'prompt');
        const requests = outsideRequests(context);
        await context.open('/dist/map/peak-map.html');
        let before = await loadMapBox(context);
        const heading = page.locator('.map-start-card h2');
        const use = page.getByRole('button', { name: 'Use my location' });
        const calls = () => page.evaluate(() => window.bpbLocation.calls());
        await afterRender(page);
        assert.equal(await calls(), 0, 'nothing is read before a click');

        await use.click();
        await page.getByText('Finding your location…').waitFor();
        assert.equal(await use.getAttribute('aria-disabled'), 'true');
        await use.click({ force: true });
        assert.equal(await calls(), 1, 'a click while locating starts nothing');
        await page.evaluate(() => window.bpbLocation.reject(0, 3));
        await page.getByText('Couldn’t get your location').waitFor();
        assert.equal(await heading.textContent(), 'Mount Rainier', 'a failure never changes the heading');
        assert.deepEqual(await loadMapBox(context), before);

        await use.click();
        await page.evaluate(([lat, lon]) => window.bpbLocation.resolve(1, lat!, lon!), [elbert.latitude, elbert.longitude]);
        await page.getByText('Starting near your location').waitFor();
        assert.equal(await heading.textContent(), 'Near your location');
        assert.deepEqual(await loadMapBox(context), before);

        // A search result replaces the location and offers the button again.
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        await field.fill('Mount Everest');
        await page.getByRole('option', { name: /^Mount Everest Mountain/ }).click();
        await heading.filter({ hasText: 'Start at Mount Everest' }).waitFor();
        // A later fix is the newer choice: it replaces the searched place too.
        await use.click();
        await page.evaluate(([lat, lon]) => window.bpbLocation.resolve(2, lat!, lon!), [elbert.latitude, elbert.longitude]);
        await heading.filter({ hasText: 'Near your location' }).waitFor();
        await page.getByRole('heading', { name: 'Mount Everest', exact: true }).waitFor({ state: 'detached' });
        assert.deepEqual(await loadMapBox(context), before);

        // A fix still pending when a coordinate is chosen is dropped.
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        await field.fill('46.85, -121.76');
        await page.getByRole('option', { name: /^Go to coordinates/ }).click();
        await heading.filter({ hasText: 'Custom starting point' }).waitFor();
        // A chosen coordinate shows its line above Load map; location changes never move it.
        before = await loadMapBox(context);
        await use.click();
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        await field.fill('46.86, -121.75');
        await page.getByRole('option', { name: /^Go to coordinates/ }).click();
        await page.evaluate(([lat, lon]) => window.bpbLocation.resolve(3, lat!, lon!), [elbert.latitude, elbert.longitude]);
        await afterRender(page);
        assert.equal(await heading.textContent(), 'Custom starting point');
        assert.equal(await page.getByText('Couldn’t get your location').count() + await page.getByText('Starting near your location').count(), 0);
        assert.deepEqual(await loadMapBox(context), before);

        // A fix pending at Load map never moves the map: it opens at the coordinate.
        // (Unit tests cover the cancel itself; the page also ignores a fix after Load map.)
        await use.click();
        assert.equal(await calls(), 5);
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.evaluate(([lat, lon]) => window.bpbLocation.resolve(4, lat!, lon!), [elbert.latitude, elbert.longitude]);
        await page.getByText(/requires WebGL 2/).waitFor();
        // The wide rail already lists the peaks near the start.
        await page.getByRole('heading', { name: 'Peaks near this location' }).waitFor();
        await page.locator('button[data-peak-id="2296"]').waitFor();
        assert.equal(await page.locator('button[data-peak-id="5736"]').count(), 0);
        assert.deepEqual(requests, []);
    },
};

// Location allowed on an earlier visit: the page opens near the user with no click.
const opensNearby: DomCase = {
    name: 'a location permission granted earlier opens the map near the user without a click',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await page.context().grantPermissions(['geolocation'], { origin: 'https://www.peakbagger.com' });
        await page.context().setGeolocation(elbert);
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Zoom in' }).waitFor();
        await page.locator('button[data-peak-id="5736"]').waitFor();
        assert.equal(await page.locator('.map-start-card').count(), 0);
        assert.equal(await page.locator('.map-locate-status').textContent(), '');
        assert.equal(await page.locator('button[data-peak-id="2296"]').count(), 0);
        await afterRender(page);
        assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'opening by itself takes no focus');
    },
};

const opening: DomCase = {
    name: 'opening near the user keeps Load map usable, yields to a search and falls back when no fix arrives',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await stubLocation(context, 'granted');
        const requests = outsideRequests(context);
        const heading = page.locator('.map-start-card h2');
        const load = page.getByRole('button', { name: 'Load map' });
        const use = page.getByRole('button', { name: 'Use my location' });
        const rainier = page.locator('button[data-peak-id="2296"]'), elbertPeak = page.locator('button[data-peak-id="5736"]');
        const calls = () => page.evaluate(() => window.bpbLocation.calls());
        const resolve = (call: number) => page.evaluate(([index, lat, lon]) => window.bpbLocation.resolve(index!, lat!, lon!),
            [call, elbert.latitude, elbert.longitude]);
        const waiting = async () => {
            await heading.filter({ hasText: 'Opening near you' }).waitFor();
            await page.getByText('Finding your location…').waitFor();
            assert.equal(await use.count(), 0);
            assert.equal(await calls(), 1);
        };

        // A search choice made meanwhile is newer, so the card waits for Load map.
        await context.open('/dist/map/peak-map.html');
        await waiting();
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        await page.getByRole('combobox', { name: 'Search places or coordinates' }).fill('Mount Everest');
        await page.getByRole('option', { name: /^Mount Everest Mountain/ }).click();
        await heading.filter({ hasText: 'Start at Mount Everest' }).waitFor();
        await resolve(0);
        await afterRender(page);
        assert.equal(await heading.textContent(), 'Start at Mount Everest');
        await use.waitFor();
        assert.deepEqual(requests, [], 'nothing is requested before the map opens');

        // Load map does not wait for the fix, and a late one never moves the map.
        await page.reload();
        await waiting();
        await load.click();
        await rainier.waitFor();
        await resolve(0);
        await afterRender(page);
        assert.equal(await elbertPeak.count(), 0);

        // The back/forward cache drops the read and starts it again on return.
        await page.reload();
        await waiting();
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
        await resolve(0);
        await afterRender(page);
        assert.equal(await heading.textContent(), 'Opening near you');
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
        // A fix that lands while the user types opens the map behind the search.
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        await field.fill('Mount');
        assert.equal(await calls(), 2);
        await resolve(1);
        await page.getByRole('button', { name: 'Zoom in' }).waitFor();
        await afterRender(page);
        assert.equal(await field.evaluate(node => node === document.activeElement), true, 'typing keeps focus');
        assert.equal(await field.inputValue(), 'Mount');

        // No fix: the map still opens, at the device's starting summit, and says why.
        for (const [code, message] of [[3, 'Couldn’t get your location'], [1, 'Location wasn’t allowed']] as const) {
            await page.reload();
            await waiting();
            await load.focus();
            await page.evaluate(value => window.bpbLocation.reject(0, value), code);
            await rainier.waitFor();
            await page.locator('.map-locate-status').filter({ hasText: message }).waitFor();
            assert.equal(await heading.count(), 0);
            await waitForCondition(() => page.evaluate(() => document.activeElement?.classList.contains('maplibregl-canvas')),
                { description: 'focus moves from the departing Load map to the map' });
        }
        // Go to my location retries from there.
        await page.getByRole('button', { name: 'Go to my location' }).click();
        await resolve(1);
        await elbertPeak.waitFor();

        // A block while opening leaves the ordinary card, with Load map in place.
        await page.setViewportSize({ width: 390, height: 790 });
        await page.reload();
        await waiting();
        const before = await loadMapBox(context);
        await page.evaluate(() => window.bpbLocation.permission('denied'));
        await page.getByText('Location is blocked for this page').waitFor();
        assert.equal(await heading.textContent(), 'Mount Rainier');
        assert.deepEqual(await loadMapBox(context), before);
    },
};

const openingWithoutSettings: DomCase = {
    name: 'a failed settings read leaves the start card even with location allowed',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await stubLocation(context, 'granted');
        await page.addInitScript(() => {
            document.addEventListener('readystatechange', () => {
                chrome.storage.local.get = (async () => { throw new Error('storage unavailable'); }) as typeof chrome.storage.local.get;
                chrome.storage.sync.get = (async () => { throw new Error('storage unavailable'); }) as typeof chrome.storage.sync.get;
            }, { once: true });
        });
        await context.open('/dist/map/peak-map.html');
        const load = page.getByRole('button', { name: 'Load map' });
        await waitForCondition(async () => await load.getAttribute('aria-disabled') === 'false', { description: 'settings read settles' });
        await afterRender(page);
        assert.equal(await page.locator('.map-start-card h2').textContent(), 'Mount Rainier');
        await page.getByRole('button', { name: 'Use my location' }).waitFor();
        assert.equal(await page.evaluate(() => window.bpbLocation.calls()), 0);
        // Each experimental layer then follows its default.
        await load.click(); await page.getByRole('button', { name: 'Overlays' }).click();
        await page.locator('.bpb-layers-row[data-layer=cell]').waitFor();
        assert.equal(await page.locator('.bpb-layers-row[data-layer=strava]').count(), 0);
    },
};

const openingHidden: DomCase = {
    name: 'a background tab reads no location until it is shown',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await stubLocation(context, 'granted');
        await page.addInitScript(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }));
        await context.open('/dist/map/peak-map.html');
        await page.locator('.map-start-card h2').filter({ hasText: 'Opening near you' }).waitFor();
        await waitForCondition(async () => await page.getByRole('button', { name: 'Load map' }).getAttribute('aria-disabled') === 'false',
            { description: 'settings read' });
        await afterRender(page);
        assert.equal(await page.evaluate(() => window.bpbLocation.calls()), 0);
        const show = () => page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, value: false });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await show();
        await page.evaluate(([lat, lon]) => window.bpbLocation.resolve(0, lat!, lon!), [elbert.latitude, elbert.longitude]);
        await page.locator('button[data-peak-id="5736"]').waitFor();

        // Revoked while hidden: showing the tab must not raise a prompt.
        await page.reload();
        await page.locator('.map-start-card h2').filter({ hasText: 'Opening near you' }).waitFor();
        await page.evaluate(() => window.bpbLocation.permission('prompt'));
        await show();
        await page.locator('.map-start-card h2').filter({ hasText: 'Mount Rainier' }).waitFor();
        await page.getByRole('button', { name: 'Use my location' }).waitFor();
        assert.equal(await page.evaluate(() => window.bpbLocation.calls()), 0);
    },
};

// Go to my location on the loaded map moves the camera only for its own click.
const locateOnMap: DomCase = {
    name: 'go to my location moves the loaded map only for its click and drops a read on a move or a summit pick',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await stubLocation(context, 'prompt');
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        const rainier = page.locator('button[data-peak-id="2296"]'), elbertPeak = page.locator('button[data-peak-id="5736"]');
        await rainier.waitFor();
        const locate = page.getByRole('button', { name: 'Go to my location' });
        const status = page.locator('.map-locate-status');
        const calls = () => page.evaluate(() => window.bpbLocation.calls());
        assert.equal(await calls(), 0, 'loading the map reads no location');
        assert.equal(await status.textContent(), '');

        await locate.click();
        await page.getByText('Finding your location…').waitFor();
        assert.equal(await locate.getAttribute('aria-disabled'), 'true');
        await locate.click({ force: true });
        assert.equal(await calls(), 1, 'a click while locating starts nothing');
        await page.evaluate(([lat, lon]) => window.bpbLocation.resolve(0, lat!, lon!), [elbert.latitude, elbert.longitude]);
        await page.getByText('Map centred near your location').waitFor();
        await elbertPeak.waitFor();
        assert.equal(await rainier.count(), 0);
        assert.ok(await locate.evaluate(node => node === document.activeElement), 'focus stays on the control');

        // Moving the map clears the result and drops a read still pending.
        await page.getByRole('button', { name: 'Zoom out' }).click();
        await waitForCondition(async () => await status.textContent() === '', { description: 'status cleared by a move' });
        await page.getByRole('button', { name: 'Zoom in' }).click();
        await locate.click();
        await page.getByRole('button', { name: 'Zoom out' }).click();
        await page.evaluate(() => window.bpbLocation.resolve(1, 46.85, -121.76));
        await afterRender(page);
        assert.equal(await status.textContent(), '');
        assert.equal(await page.getByText('Zoom in to see mapped peaks.', { exact: true }).count(), 1, 'the dropped fix did not move the map');
        assert.equal(await locate.getAttribute('aria-disabled'), 'false');

        // Picking a summit is a newer choice: a read still pending is dropped.
        await page.getByRole('button', { name: 'Zoom in' }).click();
        await locate.click();
        await elbertPeak.click();
        await page.evaluate(() => window.bpbLocation.resolve(2, 46.85, -121.76));
        await afterRender(page);
        assert.equal(await status.textContent(), '');
        assert.equal(await rainier.count(), 0, 'the dropped fix did not move the map');

        await locate.click();
        await page.evaluate(() => window.bpbLocation.reject(3, 3));
        await page.getByText('Couldn’t get your location').waitFor();
        await page.evaluate(() => window.bpbLocation.permission('denied'));
        assert.equal(await locate.getAttribute('aria-disabled'), 'true');
        await locate.click({ force: true });
        await page.getByText('Location is blocked for this page').waitFor();
        assert.equal(await calls(), 4, 'a blocked control starts no read');
    },
};

const locationBlocked: DomCase = {
    name: 'a blocked location replaces the button, and unblocking brings it back',
    viewport: { width: 390, height: 790 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await stubLocation(context, 'denied');
        await context.open('/dist/map/peak-map.html');
        const before = await loadMapBox(context);
        await page.getByText('Location is blocked for this page').waitFor();
        assert.equal(await page.getByRole('button', { name: 'Use my location' }).count(), 0);
        assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'the initial permission check does not move focus');
        await page.evaluate(() => window.bpbLocation.permission('prompt'));
        const use = page.getByRole('button', { name: 'Use my location' });
        await use.focus();
        await use.press('Enter');
        await page.evaluate(() => window.bpbLocation.permission('denied'));
        await page.getByText('Location is blocked for this page').waitFor();
        await waitForCondition(() => page.evaluate(() => document.activeElement?.textContent === 'Load map'),
            { description: 'focus on Load map when a block removes the focused button' });
        await page.evaluate(() => window.bpbLocation.resolve(0, 39.1, -106.4));
        await afterRender(page);
        assert.equal(await page.locator('.map-start-card h2').textContent(), 'Mount Rainier', 'a block drops the pending read');
        assert.deepEqual(await loadMapBox(context), before);
    },
};

const locationUnsupported: DomCase = {
    name: 'without geolocation the start card offers no location',
    viewport: { width: 390, height: 790 },
    async run(context) {
        const { page } = context;
        // The loaded map's controls need a renderer, and CI's Firefox has no WebGL 2.
        await prepare(context, true);
        await stubLocation(context, null, false);
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Use my location' }).count(), 0);
        assert.equal(await page.locator('.map-start-location, .map-start-status').count(), 0);
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.getByRole('button', { name: 'Zoom in' }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Go to my location' }).count(), 0);
    },
};

const locateOnHardware: DomCase = {
    name: 'go to my location centres the hardware map on the coarse cell and finishes a reset north',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await page.context().setGeolocation(elbert);
        await page.route('https://tiles.mapterhorn.com/**', route => {
            const tile = /\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(new URL(route.request().url()).pathname);
            return tile ? route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp',
                body: syntheticDemWebp(+tile[1], +tile[2], +tile[3]) }).catch(() => {}) : route.fulfill({ status: 404, body: '' });
        });
        await context.open('/dist/map/peak-map.html');
        await page.context().grantPermissions(['geolocation'], { origin: 'https://www.peakbagger.com' });
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.locator('.map-peak-dot[data-peak-id="2296"]').waitFor();
        const locate = page.getByRole('button', { name: 'Go to my location' });
        await locate.click();
        await page.getByText('Map centred near your location').waitFor();
        await page.locator('.map-peak-dot[data-peak-id="5736"]').waitFor();
        assert.equal(await page.locator('.map-peak-dot[data-peak-id="2296"]').count(), 0);

        // A fix that lands during Reset north's ease finishes the levelling
        // instead of freezing the map partway round.
        await page.getByRole('button', { name: 'Show 3D terrain' }).click();
        await page.getByRole('dialog', { name: 'Turn on 3D maps?' }).getByRole('button', { name: 'Enable and open 3D' }).click();
        await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
        const needle = () => page.locator('.map-compass-needle').evaluate(node => (node as SVGElement).style.transform);
        await page.locator('canvas.maplibregl-canvas').press('Shift+ArrowRight');
        await page.locator('canvas.maplibregl-canvas').press('Shift+ArrowRight');
        await waitForCondition(async () => await needle() !== 'rotate(0deg)', { description: 'the map turns' });
        await page.getByRole('button', { name: 'Reset north' }).click();
        await locate.click();
        await waitForCondition(async () => await page.getByText('Map centred near your location').count() === 1, { description: 'a second fix' });
        await afterRender(page);
        assert.equal(await needle(), 'rotate(0deg)', 'the map faces north after the jump');
    },
};

const coveredDots: DomCase = {
    name: 'a dot behind a mountain fades in 3D, stays selectable, and recovers in 2D',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await page.route('https://tiles.mapterhorn.com/**', route => {
            const tile = /\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(new URL(route.request().url()).pathname);
            // A wall just south of Rainier, between it and the north-facing camera.
            return tile ? route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp',
                body: wallDemWebp(+tile[1], +tile[2], +tile[3], { south: 46.825, north: 46.835, heightM: 6000 }) }).catch(() => {})
                : route.fulfill({ status: 404, body: '' });
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        const dot = page.locator('.map-peak-dot[data-peak-id="2296"]');
        await dot.waitFor();
        const opacities = () => page.locator('.map-peak-dot').evaluateAll(nodes =>
            nodes.map(node => [(node as HTMLElement).dataset.peakId, getComputedStyle(node).opacity]));
        assert.ok((await opacities()).every(([, opacity]) => opacity === '1'), 'every dot is opaque in 2D');
        await page.getByRole('button', { name: 'Show 3D terrain' }).click();
        await page.getByRole('dialog', { name: 'Turn on 3D maps?' }).getByRole('button', { name: 'Enable and open 3D' }).click();
        await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
        await waitForCondition(opacities, {
            description: 'the covered summit dot fading',
            isReady: dots => dots.some(([id, opacity]) => id === '2296' && opacity === '0.2'),
        });
        await afterRender(page);
        // MapLibre skips dots outside the view, so check one that is on screen.
        const front = page.locator('.map-peak-dot[data-peak-id="25797"]');
        const at = (await front.boundingBox())!, view = (await page.locator('canvas.maplibregl-canvas').boundingBox())!;
        assert.ok(at.x > view.x && at.x + at.width < view.x + view.width && at.y > view.y && at.y + at.height < view.y + view.height,
            `Alta Vista is on screen: ${JSON.stringify({ at, view })}`);
        assert.equal(await front.evaluate(node => getComputedStyle(node).opacity), '1', 'a dot in front of the wall stays opaque');
        const directory = process.env.BPB_VERIFY_ARTIFACTS;
        if (directory) await page.screenshot({ path: join(directory, `${context.engine}-covered-dots.png`) });
        const box = (await dot.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await page.getByRole('heading', { name: 'Mount Rainier', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Switch to 2D' }).click();
        await waitForCondition(opacities, {
            description: 'every dot opaque again in 2D', isReady: dots => dots.every(([, opacity]) => opacity === '1'),
        });
    },
};

// The catalog puts Mount Rainier at this point. The drawn summit is 45 m south,
// between the dot and the tilted camera, so an unmoved dot is hidden by its own crest.
const summitDots: DomCase = {
    name: 'a dot moves to the drawn summit in 3D, so its own crest never fades it, and back in 2D',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        const summit = { lat: 46.851667 - 45 / 111320, lon: -121.760278, heightM: 1500 };
        let pending = 0, since = Date.now();
        await page.route('https://tiles.mapterhorn.com/**', async route => {
            const tile = /\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(new URL(route.request().url()).pathname);
            pending++;
            await (tile ? route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp',
                body: coneDemWebp(+tile[1], +tile[2], +tile[3], summit) }) : route.fulfill({ status: 404, body: '' })).catch(() => {});
            pending--; since = Date.now();
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        const dot = page.locator('.map-peak-dot[data-peak-id="2296"]');
        await dot.waitFor();
        await page.locator('button[data-peak-id="2296"]').click();
        const tag = page.locator('.map-mark--summit');
        await tag.waitFor();
        for (let step = 0; step < 4; step++) await page.getByRole('button', { name: 'Zoom in' }).click();
        const place = () => page.evaluate(() => {
            const box = document.querySelector('.map-peak-dot[data-peak-id="2296"]')!.getBoundingClientRect(), label = document.querySelector('.map-mark--summit')!.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2, tagX: label.x + label.width / 2, tagGap: box.y + box.height / 2 - label.bottom };
        });
        const near = (a: number, b: number) => Math.abs(a - b) <= 1;
        await afterRender(page);
        const flat = await place();
        await page.getByRole('button', { name: 'Show 3D terrain' }).click();
        await page.getByRole('dialog', { name: 'Turn on 3D maps?' }).getByRole('button', { name: 'Enable and open 3D' }).click();
        await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
        const directory = process.env.BPB_VERIFY_ARTIFACTS;
        // The dot moves once every elevation tile is in; a slow tile restarts the rest.
        const drawn = async () => ({ opacity: await dot.evaluate(node => getComputedStyle(node).opacity), pending, ...await place() });
        let last = '';
        const rested = await waitForCondition(drawn, { description: 'the summit dot at rest and not covered by its own crest', timeoutMs: 20_000, isReady: now => {
            const next = JSON.stringify(now);
            if (next !== last) { last = next; since = Date.now(); }
            return now.opacity === '1' && !now.pending && Date.now() - since >= 1000;
        } });
        if (directory) await page.screenshot({ path: join(directory, `${context.engine}-summit-dot.png`) });
        assert.ok(near(rested.tagX, rested.x) && near(rested.tagGap, flat.tagGap), 'the name stays on the dot: ' + JSON.stringify({ flat, rested }));
        await page.getByRole('button', { name: 'Switch to 2D' }).click();
        await waitForCondition(place, { description: 'the dot back on its database point in 2D',
            isReady: now => near(now.x, flat.x) && near(now.y, flat.y) && near(now.tagX, flat.tagX) && near(now.tagGap, flat.tagGap) });
    },
};

// Every other case starts at Mount Rainier, the start for zones with no summit.
const atDefaultStart = (cases: DomCase[]) => cases.map(item => ({ timezoneId: 'UTC', ...item }));

// The page loads the map only while its experimental switch is on.
const mapOn = (cases: DomCase[]) => cases.map((item): DomCase => {
    const record = item.stub?.local?.bpbDeviceSettings as { settings?: { experimentalFeatures?: object } } | undefined;
    return { ...item, stub: { ...item.stub, local: { ...item.stub?.local,
        bpbDeviceSettings: { schemaVersion: 1, settings: { ...record?.settings, experimentalFeatures: { ...record?.settings?.experimentalFeatures, peakMap: true } } } } } };
});

const gateProbe = (page: DomContext['page']) => {
    const requested: string[] = [];
    page.on('request', request => requested.push(new URL(request.url()).pathname));
    return () => requested.filter(file => /peak-map\.js$|maplibre|peak-catalog|place-worker/.test(file) && !file.endsWith('.css'));
};
const setMapSwitch = (page: DomContext['page'], peakMap: boolean) => page.evaluate(on => chrome.storage.local.set({
    bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: on } } },
}), peakMap);

const gateOff = (narrow: boolean): DomCase => ({
    name: 'the switched-off page loads no map code until the feature is turned on' + (narrow ? ' at 200% text' : ''),
    viewport: narrow ? { width: 390, height: 600 } : { width: 1280, height: 800 },
    stub: { settings: { theme: narrow ? 'dark' : 'light' } },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await stubLocation(context, 'granted');
        const mapFiles = gateProbe(page);
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('heading', { name: 'The peak map is off' }).waitFor();
        if (narrow) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await afterRender(page);
        const link = page.getByRole('link', { name: 'Open Settings' });
        assert.equal(new URL(await link.evaluate(node => (node as HTMLAnchorElement).href)).pathname, '/dist/options/options.html');
        assert.equal(new URL(await link.evaluate(node => (node as HTMLAnchorElement).href)).hash, '#general-experimental');
        await page.keyboard.press('Tab');
        assert.equal(await link.evaluate(node => node === document.activeElement), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(await page.getByRole('heading').count(), 1);
        const directory = process.env.BPB_VERIFY_ARTIFACTS;
        if (directory) await page.screenshot({ path: join(directory, `${context.engine}-gate-off-${narrow ? 'narrow' : 'desktop'}.png`) });
        await page.evaluate(() => chrome.storage.sync.set({ bpbSettings: { units: 'metric' } }));
        await afterRender(page);
        assert.deepEqual(mapFiles(), []);
        assert.equal(await page.evaluate(() => window.bpbLocation.calls()), 0);

        await setMapSwitch(page, true);
        await page.getByRole('button', { name: 'Load map' }).waitFor();
        assert.equal(await page.locator('#peak-map-notice').count(), 0);
        await setMapSwitch(page, true);
        await afterRender(page);
        assert.equal(mapFiles().filter(file => file.endsWith('/peak-map.js')).length, 1);
    },
});

const gateSwitchedOff: DomCase = {
    name: 'switching the feature off reloads an open map',
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await context.open('/dist/map/peak-map.html');
        await setMapSwitch(page, true);
        await page.getByRole('button', { name: 'Load map' }).waitFor();
        // The stub starts over with the page, so the reloaded page is off again.
        const reloaded = page.waitForEvent('domcontentloaded');
        await setMapSwitch(page, false).catch(() => { /* The reload can end this call. */ });
        await reloaded;
        await page.getByRole('heading', { name: 'The peak map is off' }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Load map' }).count(), 0);
    },
};

const gateRestored = (loaded: boolean): DomCase => ({
    name: `a Back/Forward restore rechecks the switch with the map ${loaded ? 'open' : 'off'}`,
    stub: { local: { bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: loaded } } } } },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await context.open('/dist/map/peak-map.html');
        const shown = () => (loaded ? page.getByRole('button', { name: 'Load map' }) : page.getByRole('heading', { name: 'The peak map is off' })).waitFor();
        await shown();
        // A frozen page misses the change event and learns the new value by reading.
        const restore = (change: boolean) => page.evaluate(([changed, on]) => {
            if (changed) chrome.storage.local.get = (async () => ({
                bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: on } } },
            })) as unknown as typeof chrome.storage.local.get;
            dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        }, [change, !loaded] as const);
        if (loaded) {
            await page.evaluate(() => { document.documentElement.dataset.kept = ''; });
            await restore(false);
            await afterRender(page);
            assert.equal(await page.evaluate(() => 'kept' in document.documentElement.dataset), true, 'an unchanged switch keeps the map');
        }
        const reloaded = page.waitForEvent('domcontentloaded');
        await restore(true);
        await reloaded;
        await shown();
    },
});

const gateUnread: DomCase = {
    name: 'an unreadable switch keeps the map closed without calling it off',
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        const mapFiles = gateProbe(page);
        await page.addInitScript(() => {
            chrome.storage.local.get = (async () => { throw new Error('storage unavailable'); }) as typeof chrome.storage.local.get;
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('heading', { name: 'Couldn’t check your settings' }).waitFor();
        assert.equal(await page.getByRole('heading').count(), 1);
        assert.deepEqual(mapFiles(), []);
        await Promise.all([page.waitForEvent('domcontentloaded'), page.getByRole('link', { name: 'Reload' }).click()]);
        await page.getByRole('heading', { name: 'Couldn’t check your settings' }).waitFor();
    },
};

const webGlDenial: DomCase = {
    name: 'WebGL denial leaves local peak planning usable without a map or provider requests',
    viewport: { width: 390, height: 790 },
    stub: { settings: { theme: 'dark' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await denyWebGl(context);
        const providers: string[] = [];
        page.on('request', request => {
            if (!request.url().startsWith('https://www.peakbagger.com/')) providers.push(request.url());
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.getByText(/requires WebGL 2/).waitFor();
        await page.getByRole('button', { name: 'Peaks near this location' }).click();
        await page.locator('button[data-peak-id="2296"]').click();
        await page.getByRole('heading', { name: 'Mount Rainier' }).waitFor();
        assert.equal(await page.locator('canvas.maplibregl-canvas').count(), 0);
        assert.equal(await page.getByRole('combobox', { name: 'Base map' }).count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Inspect point' }).count(), 0);
        assert.deepEqual(providers, []);
        const retry = page.getByRole('button', { name: 'Retry map' });
        const bounds = await retry.boundingBox();
        await retry.focus(); await retry.press('Enter');
        await page.getByText(/requires WebGL 2/).waitFor();
        assert.deepEqual(await retry.boundingBox(), bounds);
        assert.equal(await retry.evaluate(node => node === document.activeElement), true);
        assert.deepEqual(providers, []);
    },
};

// A reply can also arrive with only a millisecond left. Exercise that
// boundary during the first busy render with the shipped controller and UI.
const expiringLiveReply: DomCase = {
    name: 'live peaks automatically recheck when the first busy render crosses the deadline',
    viewport: { width: 390, height: 790 }, stub: { settings: { theme: 'dark' } },
    async run(context) {
        const { page } = context;
        await prepare(context, true);
        await page.addInitScript(requestType => {
            const fixture: Window['bpbDeadlineFixture'] = { retries: [], crossedDuringBusy: false };
            window.bpbDeadlineFixture = fixture;
            const wallTime = Date.now;
            let deadline = 0;
            Date.now = () => {
                if (!deadline || fixture.crossedDuringBusy) return wallTime();
                // Hold the final millisecond only until the app commits its busy status.
                const status = document.querySelector('.peak-live [role="status"]');
                if (status?.textContent !== 'Peakbagger is busy.') return deadline - 1;
                fixture.crossedDuringBusy = true;
                return wallTime();
            };
            document.addEventListener('DOMContentLoaded', () => {
                const send = chrome.runtime.sendMessage.bind(chrome.runtime);
                chrome.runtime.sendMessage = ((message: { type?: string; retry?: boolean }) => {
                    if (message.type !== requestType) return send(message);
                    fixture.retries.push(message.retry === true);
                    if (fixture.retries.length === 1) {
                        deadline = wallTime();
                        return Promise.resolve({ kind: 'limited', retryAt: deadline });
                    }
                    return Promise.resolve({ kind: 'unavailable' });
                }) as typeof send;
            }, { once: true });
        }, LIVE_PEAKS_REQUEST);
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        const result = await waitForCondition(() => page.evaluate(() => ({
            ...window.bpbDeadlineFixture, status: document.querySelector('.peak-live [role="status"]')?.textContent,
        })), {
            description: 'automatic live recheck after the busy render crosses the deadline',
            isReady: reading => reading.status === 'Live peaks unavailable.',
        });
        assert.equal(result.crossedDuringBusy, true);
        assert.deepEqual(result.retries, [false, false]);
    },
};

const liveSupplement = (narrow: boolean, enlarged = false): DomCase => ({
    name: 'live peak supplement keeps bundled dots and retry anchored in '
        + (enlarged ? 'enlarged narrow dark' : narrow ? 'narrow dark' : 'desktop light') + ' layout',
    viewport: narrow ? { width: 390, height: 790 } : { width: 1280, height: 800 },
    stub: { settings: { theme: narrow ? 'dark' : 'light' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        type Request = { type: string; id: string; retry?: boolean };
        const evidence = process.env.BPB_LIVE_PEAK_EVIDENCE;
        const snapshot = async (stage: string) => {
            if (evidence) await page.screenshot({ path: join(evidence,
                `${context.engine}-${enlarged ? 'enlarged' : narrow ? 'narrow' : 'desktop'}-${stage}.png`) });
        };
        const requests: { message: Request; offlineVisible: boolean; respond: (reply: LivePeakReply) => void }[] = [];
        const cancelled: string[] = [];
        await page.exposeBinding('bpbMarkerFixture', (_source, message: Request, offlineVisible: boolean) => {
            if (message.type === LIVE_PEAKS_CANCEL) { cancelled.push(message.id); return { kind: 'cancelled' }; }
            return new Promise<LivePeakReply>(respond => requests.push({ message, offlineVisible, respond }));
        });
        await context.open('/dist/map/peak-map.html');
        if (enlarged) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await page.evaluate(({ request, cancel }) => {
            const api = chrome.runtime;
            const send = api.sendMessage.bind(api);
            api.sendMessage = ((message: { type?: string }) => {
                if (message.type !== request && message.type !== cancel) return send(message);
                const bundled = document.querySelector('.map-peak-dot[data-peak-id="2296"]');
                return window.bpbMarkerFixture(message, !!bundled?.getClientRects().length);
            }) as typeof api.sendMessage;
        }, { request: LIVE_PEAKS_REQUEST, cancel: LIVE_PEAKS_CANCEL });
        const waitForRead = (index: number) => waitForCondition(() => requests[index], {
            description: 'held viewport request #' + (index + 1),
        });
        assert.equal(requests.length, 0, 'the unopened map makes no live request');
        const added = page.locator('.map-peak-dot[data-peak-id="-900000001"]');
        const bundled = page.locator('.map-peak-dot[data-peak-id="2296"]');
        const liveDocument = '<ts><t i="-900000001" n="Fixture Summit" a="46.87" o="-121.74" r="10" />'
            + '<t i="2296" n="Duplicate Rainier" a="46.87" o="-121.73" r="999" />'
            + '<t i="-900000001" n="Duplicate Fixture" a="46.87" o="-121.73" r="5" />'
            + '<t i="-900000002" n="Outside View" a="28" o="-121" r="999" /></ts>';
        try {
            await page.getByRole('button', { name: 'Load map' }).click();
            const first = await waitForRead(0);
            assert.equal(first.offlineVisible, true, 'the marker is painted before the live request is dispatched');
            await bundled.waitFor();
            assert.equal(await added.count(), 0);
            first.respond({ kind: 'verify' });
            await page.getByText('Verify on Peakbagger, then refresh.', { exact: true }).filter({ visible: true }).waitFor();
            assert.equal(await bundled.isVisible(), true);
            await snapshot('verification');
            const refresh = page.getByRole('button', { name: 'Refresh live peaks' });
            await refresh.scrollIntoViewIfNeeded();
            await refresh.focus();
            const geometry = () => refresh.evaluate((node, narrowLayout) => {
                const rect = (element: Element) => {
                    const { x, y, width, height } = element.getBoundingClientRect();
                    return [x, y, width, height];
                };
                const heading = document.querySelector(narrowLayout ? '.rail-disclosure' : '#peaks-in-view-heading')!;
                const rail = document.getElementById('map-peak-rail')!;
                return [...rect(node), ...rect(heading), ...rect(document.getElementById('bpb-map-viewport')!), rail.scrollTop, scrollY];
            }, narrow);
            const anchor = await geometry();
            const dotBounds = await bundled.boundingBox();
            await refresh.press('Enter');
            const second = await waitForRead(1);
            assert.equal(second.message.retry, true);
            await page.getByText('Checking for more peaks…', { exact: true }).waitFor();
            assert.equal(await refresh.getAttribute('aria-disabled'), 'true');
            await refresh.press('Enter');
            assert.equal(requests.length, 2, 'busy keyboard activation does not start a second read');
            assert.deepEqual(await geometry(), anchor);
            assert.ok(await refresh.evaluate(node => node === document.activeElement));
            await snapshot('pending');
            second.respond({ kind: 'ready', documents: [liveDocument], viaTab: true });
            await added.waitFor();
            await page.getByText('Live peaks checked.', { exact: true }).waitFor();
            assert.equal(await added.count(), 1);
            assert.equal(await page.locator('.map-peak-dot[data-peak-id="-900000002"]').count(), 0);
            const placed = (await bundled.boundingBox())!;
            assert.ok(dotBounds && placed.x > dotBounds.x + 10 && placed.y < dotBounds.y - 10,
                'a bundled peak moves to the position Peakbagger lists');
            assert.equal(await page.getByRole('button', { name: /Duplicate Rainier/, includeHidden: true }).count(), 0, 'the bundled name stays');
            assert.deepEqual(await geometry(), anchor);
            assert.ok(await refresh.evaluate(node => node === document.activeElement));
            await snapshot('ready');
            // A small pan keeps the live-only dot painted through the new
            // view's settle, its request and an unavailable reply.
            await added.evaluate(node => {
                const watch = window as Window & { bpbLiveDotDropped?: boolean };
                watch.bpbLiveDotDropped = false;
                new MutationObserver(() => { if (!node.isConnected) watch.bpbLiveDotDropped = true; })
                    .observe(document.body, { childList: true, subtree: true });
            });
            await page.locator('canvas.maplibregl-canvas').focus();
            await page.keyboard.press('ArrowRight');
            const panned = await waitForRead(2);
            assert.equal(panned.message.retry, false);
            panned.respond({ kind: 'unavailable' });
            await page.getByText('Live peaks unavailable.', { exact: true }).filter({ visible: true }).waitFor();
            assert.equal(await added.count(), 1);
            assert.equal(await page.evaluate(() => (window as Window & { bpbLiveDotDropped?: boolean }).bpbLiveDotDropped), false,
                'the live-only dot blinked off during the pan');
            // A rate limit shows busy, then checks the view again by itself
            // once the cooldown ends.
            await refresh.press('Enter');
            const limited = await waitForRead(3);
            // Generous enough to outlast the binding round trip under load.
            limited.respond({ kind: 'limited', retryAt: Date.now() + 3000 });
            const busy = page.getByText('Peakbagger is busy.', { exact: true }).filter({ visible: true });
            await busy.waitFor();
            // Distinguish a cooldown stuck on busy from a missing request after it clears.
            await busy.waitFor({ state: 'hidden', timeout: 30_000 });
            const afterCooldown = await waitForRead(4);
            assert.equal(afterCooldown.message.retry, true, 'the recheck still carries the Refresh');
            afterCooldown.respond({ kind: 'unavailable' });
            await page.getByText('Live peaks unavailable.', { exact: true }).filter({ visible: true }).waitFor();
            assert.equal(await added.count(), 1);
            // Panning back shows the earlier answer without asking again.
            await page.locator('canvas.maplibregl-canvas').focus();
            await page.keyboard.press('ArrowLeft');
            await page.getByText('Live peaks checked.', { exact: true }).filter({ visible: true }).waitFor();
            // The status is known as soon as the camera stops. Refresh works once the view settles.
            await page.getByText('Updating peaks in view…', { exact: true }).first().waitFor({ state: 'detached' });
            assert.equal(requests.length, 5, 'ground already answered needs no request');
            await refresh.press('Enter');
            const stale = await waitForRead(5);
            await page.getByRole('button', { name: 'Zoom out' }).click();
            await page.getByText('Zoom in to see mapped peaks.', { exact: true }).filter({ visible: true }).waitFor();
            await waitForCondition(() => cancelled.includes(stale.message.id), { description: 'cancel for below-threshold view' });
            stale.respond({ kind: 'ready', documents: [liveDocument], viaTab: true });
            await bundled.waitFor({ state: 'detached' });
            assert.equal(await added.count(), 0);
            assert.equal(requests.length, 6);
        } finally {
            for (const pending of requests) pending.respond({ kind: 'cancelled' });
        }
    },
});

// Areas saved by an earlier map tab arrive after the bundled dots
// paint and a summit is open, the slowest order a real page can see.
const savedLiveAreas: DomCase = {
    name: 'saved Peakbagger areas move an open summit with its dot and need no new lookup',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        // An open write transaction holds the page's own read until released.
        await page.addInitScript(({ name, version }) => {
            const request = indexedDB.open(name, version);
            request.onupgradeneeded = () => { request.result.createObjectStore('areas'); };
            request.onsuccess = () => {
                const database = request.result, transaction = database.transaction('areas', 'readwrite'), store = transaction.objectStore('areas');
                let held = true;
                const hold = () => { if (held) store.get('current').onsuccess = hold; else database.close(); };
                (window as Window & { bpbReleaseAreas?: () => void }).bpbReleaseAreas = () => { held = false; };
                store.put([{ at: Date.now(), bounds: { west: -123, south: 46, east: -120.5, north: 47.5 },
                    peaks: [{ id: 2296, name: 'Saved Rainier', latitude: 46.8612, longitude: -121.7434, prominence: 4027 }] }], 'current');
                hold();
            };
        }, { name: LIVE_AREAS_DB, version: LIVE_AREAS_VERSION });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        const dot = page.locator('.map-peak-dot[data-peak-id="2296"]');
        await dot.waitFor();
        await page.getByText('Live peaks unavailable.', { exact: true }).waitFor();
        await page.locator('#peak-browser').getByRole('button', { name: /Mount Rainier/ }).click();
        await page.getByRole('heading', { name: 'Mount Rainier', exact: true }).waitFor();
        const card = page.locator('.planning-trigger').first();
        await card.focus();
        const before = (await dot.boundingBox())!;
        await page.evaluate(() => (window as Window & { bpbReleaseAreas?: () => void }).bpbReleaseAreas!());
        await page.getByText('46.8612°, -121.7434°', { exact: true }).waitFor();
        assert.ok(await card.evaluate(node => node === document.activeElement), 'an open card keeps focus');
        const after = (await dot.boundingBox())!;
        assert.ok(after.x > before.x + 2 && after.y < before.y - 2, `the dot moves with its summit: ${JSON.stringify([before, after])}`);
        assert.equal(await dot.getAttribute('data-selected'), 'true');
        assert.equal(await page.locator('.map-mark--place').count(), 0, 'the open summit is marked once');
        await page.getByRole('button', { name: /Peaks in view/ }).first().click();
        await page.getByText('Live peaks checked.', { exact: true }).waitFor();
        const lookups = () => page.evaluate(type => (globalThis as unknown as { __bpbDomTier: { messages: { type?: string }[] } })
            .__bpbDomTier.messages.filter(message => message.type === type).length, LIVE_PEAKS_REQUEST);
        assert.equal(await lookups(), 1);
        await page.getByRole('button', { name: 'Zoom in' }).click();
        await page.getByText('Updating peaks in view…', { exact: true }).first().waitFor({ state: 'detached' });
        await page.getByText('Live peaks checked.', { exact: true }).waitFor();
        assert.equal(await lookups(), 1, 'zooming into a saved area asks for nothing');
    },
};

const coldPlaceSearch: DomCase = {
    name: 'cold outdoor search finds aliases and retains a selected summit below the ordinary dot threshold',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        let releaseAliases = () => {};
        const aliases = new Promise<void>(resolve => { releaseAliases = resolve; });
        await page.route('**/map/peak-search.json', async route => { await aliases; await route.fallback(); });
        let externalRequests = 0;
        page.on('request', request => { if (new URL(request.url()).host !== 'www.peakbagger.com') externalRequests++; });
        await context.open('/dist/map/peak-map.html');
        const trigger = page.getByRole('button', { name: 'Search places or coordinates' });
        await trigger.press('Enter');
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        // Coordinates read the same in results as in the rail and readout.
        await field.fill('-121.76, 46.85');
        await page.getByRole('option', { name: 'Go to coordinates Longitude first · 46.8500°, -121.7600°' }).waitFor();
        await field.fill('Glacier Peak');
        const matches = page.getByRole('option', { name: /^Glacier Peak Mountain/ });
        await matches.first().waitFor();
        await field.and(page.locator('[aria-busy="false"]')).waitFor();
        assert.ok(await matches.count() > 1);
        await field.press('Enter');
        assert.ok(await field.getAttribute('aria-activedescendant'));
        assert.equal(await page.getByRole('heading', { name: 'Mount Rainier' }).count(), 1, 'an ambiguous Enter must leave the starting view alone');
        // Arrow keys move the active option without leaving the field.
        const active = () => field.evaluate(node => document.getElementById(node.getAttribute('aria-activedescendant') ?? '')?.textContent ?? '');
        const options = page.getByRole('option');
        assert.equal(await active(), await options.nth(0).textContent());
        await field.press('ArrowDown');
        assert.equal(await active(), await options.nth(1).textContent());
        assert.equal(await options.nth(1).getAttribute('aria-selected'), 'true');
        await field.press('ArrowUp');
        assert.equal(await active(), await options.nth(0).textContent());
        assert.ok(await field.evaluate(node => node === document.activeElement));
        await field.press('Escape');
        assert.equal(await field.getAttribute('aria-expanded'), 'false');
        assert.ok(await field.evaluate(node => node === document.activeElement));
        await field.press('Escape');
        assert.ok(await trigger.evaluate(node => node === document.activeElement));
        await trigger.click();
        const compose = async (text: string) => field.evaluate((node, value) => {
            const input = node as HTMLInputElement;
            input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            input.value = value;
            input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: value, isComposing: true }));
        }, text);
        await field.fill('');
        await compose('珠穆朗玛峰');
        assert.equal(await page.locator('.place-search-status').textContent(), '', 'unfinished text has no search verdict');
        try {
            await field.dispatchEvent('compositionend');
            await field.and(page.locator('[aria-busy="true"]')).waitFor();
            await page.getByText('Searching places…', { exact: true }).waitFor();
        } finally { releaseAliases(); }
        await page.getByRole('option', { name: /^Mount Everest Mountain/ }).waitFor();
        await field.press('ArrowDown');
        assert.ok(await field.getAttribute('aria-activedescendant'));
        await compose('Tahoma');
        assert.equal(await field.getAttribute('aria-expanded'), 'false');
        assert.equal(await field.getAttribute('aria-activedescendant'), null);
        assert.equal(await options.count(), 0, 'the previous query has no selectable suggestions while composing');
        await field.dispatchEvent('compositionend');
        await page.getByRole('option', { name: /^Mount Rainier Mountain/ }).first().waitFor();
        await field.fill('珠穆朗玛峰');
        await page.getByRole('option', { name: /^Mount Everest Mountain/ }).waitFor();
        await field.and(page.locator('[aria-busy="false"]')).waitFor();
        assert.equal(externalRequests, 0, 'cold bundled search must stay in the package');
        await field.press('Enter');
        const details = page.getByRole('heading', { name: 'Mount Everest', exact: true });
        await details.waitFor();
        assert.ok(await details.evaluate(node => node === document.activeElement));
        await page.getByRole('button', { name: 'Back to results' }).click();
        assert.equal(await field.inputValue(), '珠穆朗玛峰');
        assert.ok(await field.getAttribute('aria-activedescendant'));
        await page.getByRole('button', { name: 'Done with search' }).click();
        assert.ok(await trigger.evaluate(node => node === document.activeElement));
        assert.equal(await page.locator('.map-start-card h2').textContent(), 'Start at Mount Everest');
        await page.getByRole('button', { name: 'Load map' }).click();
        const label = page.locator('.map-mark--summit').filter({ hasText: 'Mount Everest' });
        await label.waitFor();
        await page.getByRole('button', { name: 'Zoom out' }).click();
        await page.locator('.map-mark--place[data-summit=true]').waitFor();
        assert.equal(await page.locator('.map-peak-dot').count(), 0);
        assert.equal(await label.isVisible(), true);
    },
};

const offlineSearch = (narrow: boolean): DomCase => ({
    name: 'bundled outdoor search recovers offline and keeps the field anchored' + (narrow ? ' at 200% text' : ''),
    viewport: narrow ? { width: 390, height: 790 } : { width: 1280, height: 800 },
    stub: { settings: { theme: narrow ? 'dark' : 'light' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        let release = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        let attempts = 0;
        await page.route('**/map/place-worker.js', async route => {
            if (++attempts === 1) {
                await held;
                await route.fulfill({ status: 404, body: '' });
            } else await route.fallback();
        });
        await context.open('/dist/map/peak-map.html');
        if (narrow) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        const panel = page.locator('[data-place-search-panel]');
        const trigger = page.getByRole('button', { name: 'Search places or coordinates' });
        const field = panel.getByRole('combobox');
        const done = panel.getByRole('button', { name: 'Done with search' });
        const layout = () => field.evaluate(node => {
            const box = (el: Element) => {
                const { x, y, width, height } = el.getBoundingClientRect();
                return [x, y, width, height];
            };
            return [...box(node.parentElement!), ...box(document.querySelector('.place-search-done')!),
                ...box(document.querySelector('.map-start-card h2')!), scrollY, document.querySelector('.map-workspace')!.scrollTop];
        });
        const capture = async (stage: string) => {
            const dir = process.env.BPB_PLACE_SEARCH_EVIDENCE;
            if (dir) await page.screenshot({ path: join(dir, [context.engine, narrow ? 'narrow' : 'desktop', 'offline', stage].join('-') + '.png') });
        };
        await trigger.press('Enter');
        await field.fill('46.85, -121.76');
        await panel.getByRole('option', { name: /Go to coordinates/ }).waitFor();
        assert.equal(attempts, 0, 'coordinates must not start the worldwide index');
        const anchor = await layout();
        try {
            await field.fill('Emmons Glacier');
            await panel.getByText('Searching places…', { exact: true }).waitFor();
            assert.deepEqual(await layout(), anchor);
            await capture('pending');
        } finally { release(); }
        await panel.getByText(/Place data unavailable/).waitFor();
        assert.equal(await field.evaluate(node => document.activeElement === node), true);
        assert.deepEqual(await layout(), anchor);
        await capture('error');
        await done.press('Enter');
        await trigger.press('Enter');
        await panel.getByRole('option', { name: /^Emmons Glacier Glacier/ }).waitFor({ timeout: 20_000 });
        assert.deepEqual(await layout(), anchor);
        assert.equal(await field.evaluate(node => document.activeElement === node), true);
        assert.equal(await panel.getByRole('button', { name: 'Search online' }).count(), 0);
        if (!narrow) {
            // A full provisional catalog list must not crowd out the results
            // of an explicitly submitted one-character worldwide lookup.
            await field.fill('A');
            await panel.getByRole('option').nth(11).waitFor();
            await field.press('Enter');
            await field.and(page.locator('[aria-busy="false"]')).waitFor();
            assert.ok(await panel.locator('[role=option][id*="-geo-"]').count(),
                'Enter froze the twelve provisional summit rows and hid worldwide matches');
        }
        await field.fill('lakes');
        await panel.getByText('Add a region, such as Lakes, WA.', { exact: true }).waitFor();
        await field.fill('lake: Lake Como');
        await panel.getByRole('option').first().filter({ hasText: 'Lago di Como' }).waitFor();
        await panel.getByText('More matches found. Refine the name or region.', { exact: true }).waitFor();
        await capture('results');
        assert.deepEqual(await layout(), anchor);
        await field.fill('Lake Serene, near Index, WA');
        await panel.getByRole('option', { name: /Lake Serene.*near Index, WA/ }).waitFor();
        await field.press('ArrowDown');
        await field.press('Enter');
        await page.getByRole('heading', { name: 'Lake Serene', exact: true }).waitFor();
        await page.getByRole('link', { name: 'GeoNames (CC BY 4.0)' }).waitFor();
        await capture('details');
        await page.getByRole('button', { name: 'Back to results' }).press('Enter');
        assert.equal(await field.inputValue(), 'Lake Serene, near Index, WA');
        assert.match(await field.getAttribute('aria-activedescendant') ?? '', /geo-\d+$/);
        assert.equal(attempts, 2, 'returning to results should reuse the completed selection');
    },
});

const placeSearchEndpoint = 'https://outdoor-search.example.invalid/v1/place-search';
const onlinePlaceSearch = (size: 'desktop' | 'narrow' | 'enlarged'): DomCase => ({
    name: 'outdoor search consent, result navigation and anchored failures in ' + size + ' layout',
    viewport: size === 'desktop' ? { width: 1280, height: 800 } : { width: 390, height: 790 },
    stub: { settings: { theme: size === 'desktop' ? 'light' : 'dark' } },
    async run(context) {
        const { page } = context;
        await prepare(context, false, placeSearchEndpoint);
        type Reply = { status?: number; json?: unknown };
        const sent: { input: PlaceRequest; respond: (reply: Reply) => void }[] = [];
        const waitForRead = (index: number) => waitForCondition(() => sent[index], { description: 'place request #' + (index + 1) });
        await page.route(placeSearchEndpoint, async route => {
            const request = route.request();
            assert.equal(request.method(), 'POST');
            assert.equal(request.headers()['content-type'], 'text/plain');
            assert.equal(request.headers().referer, undefined);
            assert.equal(request.headers().cookie, undefined);
            const reply = await new Promise<Reply>(respond => sent.push({ input: request.postDataJSON() as PlaceRequest, respond }));
            await route.fulfill({ ...reply, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' } }).catch(() => {});
        });
        await context.open('/dist/map/peak-map.html');
        if (size === 'enlarged') await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        const evidence = process.env.BPB_PLACE_SEARCH_EVIDENCE;
        const screenshot = async (stage: string) => {
            if (evidence) await page.screenshot({ path: join(evidence, [context.engine, size, stage].join('-') + '.png') });
        };
        const trigger = page.getByRole('button', { name: 'Search places or coordinates' });
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        const searchPanel = page.getByRole('region', { name: 'Search places or coordinates' });
        const feedback = searchPanel.getByRole('status');
        const rect = () => field.evaluate(node => {
            const area = document.querySelector('.place-search-scope .map-button');
            const bounds = (element: Element | null) => {
                const box = element?.getBoundingClientRect();
                return box ? [box.x, box.y, box.width, box.height] : [];
            };
            return [...bounds(node), ...bounds(area), ...bounds(document.getElementById('bpb-map-viewport')), scrollY];
        });
        const lakes = [{ id: 41, name: 'Lake Serene', locality: 'near Index, WA', kind: 'lake', latitude: 47.8, longitude: -121.55, match: 0 },
            { id: 42, name: 'Lake Serene', locality: 'near Lynnwood, WA', kind: 'lake', latitude: 47.88, longitude: -122.28, match: 0 }];
        const response = (results: unknown[]) => ({ json: { version: 1, dataset: '2026-11-29', truncated: false, results } });
        try {
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            await trigger.click();
            await field.fill('Lake Serene, WA');
            const enable = searchPanel.getByRole('button', { name: 'Search online' });
            await enable.waitFor();
            assert.equal(sent.length, 0);
            assert.ok((await enable.boundingBox())!.height >= 44);
            await enable.press('Enter');
            const first = await waitForRead(0);
            assert.deepEqual(first.input, { version: 1, name: 'Lake Serene', locality: 'WA' });
            await feedback.getByText('Searching for more places…', { exact: true }).waitFor();
            const anchor = await rect();
            await screenshot('pending');
            first.respond(response(lakes));
            const options = page.getByRole('option', { name: /^Lake Serene Lake/ });
            await options.first().waitFor();
            assert.equal(await options.count(), 2);
            assert.deepEqual(await rect(), anchor);
            assert.ok((await options.first().boundingBox())!.height >= 44);
            const clearSpace = await field.evaluate(node => {
                const clear = document.querySelector('.place-search-clear')!;
                const { right } = node.getBoundingClientRect();
                const style = getComputedStyle(node);
                return clear.getBoundingClientRect().left - (right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth));
            });
            assert.ok(clearSpace >= -.5, 'enlarged text must end before the clear button, which overlaps by ' + -clearSpace + 'px');
            await screenshot('results');
            await field.press('Enter');
            assert.ok(await field.getAttribute('aria-activedescendant'), 'same-name lakes require a second selection');
            const lynnwood = page.getByRole('option', { name: /Lake Serene.*near Lynnwood/ });
            await lynnwood.click();
            const title = page.getByRole('heading', { name: 'Lake Serene' });
            await title.waitFor();
            await page.locator('.place-details').getByText('Lake · near Lynnwood, WA', { exact: true }).waitFor();
            await page.locator('.map-mark--place[data-place-key=geo-42]').waitFor();
            await page.getByRole('button', { name: 'Back to results' }).click();
            assert.equal(await field.inputValue(), 'Lake Serene, WA');
            assert.match(await field.getAttribute('aria-activedescendant') ?? '', /geo-42$/);
            await searchPanel.getByRole('button', { name: 'Search this area' }).click();
            const scoped = await waitForRead(1);
            assert.ok(scoped.input.bounds && scoped.input.bounds.north > scoped.input.bounds.south);
            scoped.respond({ status: 503 });
            await feedback.getByText('Online search unavailable.', { exact: true }).waitFor();
            const retry = searchPanel.getByRole('button', { name: 'Retry', exact: true });
            await retry.scrollIntoViewIfNeeded();
            const before = await retry.boundingBox();
            await retry.press('Enter');
            const third = await waitForRead(2);
            assert.deepEqual(third.input, scoped.input);
            assert.equal(await retry.getAttribute('aria-disabled'), 'true');
            assert.deepEqual(await retry.boundingBox(), before);
            await retry.press('Enter');
            assert.equal(sent.length, 3);
            third.respond(response([lakes[1]]));
            await options.first().waitFor();
            await page.waitForFunction(() => document.activeElement?.classList.contains('place-search-input'));
            await field.evaluate(node => {
                const input = node as HTMLInputElement;
                input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
                input.value = '湖';
                input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '湖', isComposing: true }));
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
            });
            assert.equal(await searchPanel.isVisible(), true, 'Escape during composition belongs to the input method');
            await field.dispatchEvent('compositionend');
            await field.fill('maps.app.goo.gl/secret note');
            await feedback.getByText('No coordinates found in this link', { exact: true }).waitFor();
            await field.press('Enter');
            await field.fill('Emmons Glacier');
            const final = await waitForRead(3);
            assert.equal(final.input.name, 'Emmons Glacier');
            final.respond({ status: 410 });
            await feedback.getByText('Online search unavailable.', { exact: true }).waitFor();
            assert.equal(await searchPanel.getByRole('button', { name: 'Search online' }).count(), 0);
            assert.equal(await searchPanel.getByRole('button', { name: 'Turn off online search' }).count(), 0);
            await searchPanel.getByRole('button', { name: 'Done with search' }).click();
            assert.ok(await trigger.evaluate(node => node === document.activeElement));
            assert.equal(await title.isVisible(), true, 'remote search failures preserve the last selection');
        } finally { for (const request of sent) request.respond({ status: 503 }); }
    },
});

const fixtureUrl = process.env.BPB_PLACE_SEARCH_FIXTURE_URL;
if (fixtureUrl && (!validSearchEndpoint(fixtureUrl) || new URL(fixtureUrl).hostname !== '127.0.0.1')) {
    throw new Error('Outdoor search integration requires a disposable TLS loopback service.');
}
const placeServiceCases: DomCase[] = fixtureUrl ? [{
    name: 'outdoor search queries the GeoNames loopback service over HTTPS',
    viewport: { width: 1280, height: 800 },
    trustFixtureCertificate: true,
    async run(context) {
        const { page } = context;
        await prepare(context, false, fixtureUrl);
        // The DOM tier aborts every unplanned request; let only this exact
        // fixture endpoint reach the real ephemeral service.
        const endpoint = fixtureUrl!;
        const replies: string[] = [];
        await page.context().grantPermissions(['local-network-access'], { origin: 'https://www.peakbagger.com' });
        await page.route(endpoint, route => route.continue());
        page.on('requestfailed', request => { if (request.url() === endpoint) replies.push(request.failure()?.errorText ?? 'failed'); });
        page.on('response', response => { if (response.url() === endpoint) replies.push('HTTP ' + response.status()); });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        await field.fill('Lake Serene, WA');
        await page.getByRole('button', { name: 'Search online' }).click();
        await page.getByRole('option', { name: /Lake Serene.*near Index/ }).waitFor().catch(error => {
            throw new Error('Expected a lake from the TLS fixture. Service requests: ' + replies.join(', '), { cause: error });
        });
        await page.getByRole('option', { name: /Lake Serene.*near Lynnwood/ }).waitFor();
        for (const [name, label] of [['Chinook Pass', /Mountain pass/], ['Emmons Glacier', /Glacier/], ['Carbon River', /Waterway/],
            ['Fryingpan Creek', /Waterway/]] as const) {
            await field.fill(name);
            await page.getByRole('option', { name: label }).filter({ hasText: name }).waitFor();
        }
        await field.press('Enter');
        await page.getByRole('heading', { name: 'Fryingpan Creek' }).waitFor();
        await page.getByRole('link', { name: 'GeoNames (CC BY 4.0)', exact: true }).waitFor();
    },
}] : [];

// Hold MapLibre's next render until the pending UI has been measured. The
// real renderer still opens a WebGL context and emits the loss event.
const holdMapFrames = (page: DomContext['page']) => page.evaluate(() => {
    const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;
    window.requestAnimationFrame = callback => { frames.set(--next, callback); return next; };
    window.cancelAnimationFrame = id => { if (id < 0) frames.delete(id); else cancel.call(window, id); };
    window.bpbReleaseMapFrames = () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        frames.forEach(callback => callback(performance.now()));
    };
});

const setTabHidden = (page: DomContext['page'], hidden: boolean) => page.evaluate(value => {
    if (value) {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    } else {
        delete (document as { hidden?: boolean }).hidden;
        delete (document as { visibilityState?: string }).visibilityState;
    }
    document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

async function loseGraphics(canvas: Locator) {
    const renderer = await canvas.evaluate(element => {
        const gl = (element as HTMLCanvasElement).getContext('webgl2');
        const extension = gl?.getExtension('WEBGL_lose_context');
        const info = gl?.getExtension('WEBGL_debug_renderer_info');
        if (!gl || !extension || !info) throw new Error('WebGL loss and renderer information are required by this fixture.');
        const name = gl.getParameter(info.UNMASKED_RENDERER_WEBGL) as string;
        extension.loseContext();
        return name;
    });
    assert.ok(renderer && !/software|swiftshader|llvmpipe/i.test(renderer), `hardware WebGL required (${renderer})`);
}

const graphicsActions = (narrow: boolean): DomCase => ({
    name: 'graphics startup and retry keep actions anchored and respect moved focus' + (narrow ? ' at 200% text' : ''),
    viewport: narrow ? { width: 390, height: 790 } : { width: 1280, height: 800 },
    stub: { settings: { theme: narrow ? 'dark' : 'light' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await context.open('/dist/map/peak-map.html');
        if (narrow) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        const screenshot = async (state: string) => {
            const directory = process.env.BPB_VERIFY_ARTIFACTS;
            if (directory) await page.screenshot({ path: join(directory, `${context.engine}-${narrow ? 'narrow' : 'desktop'}-graphics-${state}.png`) });
        };
        const layout = (action: ReturnType<typeof page.getByRole>) => action.evaluate(button => {
            const card = button.closest('.map-start-card')!;
            const bounds = (element: Element) => {
                const { x, y, width, height } = element.getBoundingClientRect();
                return [x, y, width, height];
            };
            return [...bounds(button), ...bounds(card), ...bounds(card.querySelector('h2')!), scrollY,
                card.parentElement!.scrollTop, document.querySelector('.map-workspace')!.scrollTop];
        });
        const sameLayout = (before: number[], after: number[]) => before.every((value, index) => Math.abs(value - after[index]) <= .5);
        const load = page.getByRole('button', { name: 'Load map' });
        const search = page.getByRole('button', { name: 'Search places or coordinates' });
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        const canvas = page.locator('canvas.maplibregl-canvas');
        await holdMapFrames(page);
        const before = await layout(load), searchBefore = await search.boundingBox();
        await load.press('Enter');
        assert.equal(await load.getAttribute('aria-disabled'), 'true');
        assert.equal(await load.evaluate(node => node === document.activeElement), true);
        const pending = await layout(load);
        await page.evaluate(async () => {
            const { bpbSettings } = await chrome.storage.sync.get('bpbSettings') as { bpbSettings: object };
            await chrome.storage.sync.set({ bpbSettings: { ...bpbSettings, rememberMapLayer: true, mapLastLayer: 'L_OT' } });
        });
        await page.getByRole('status').filter({ hasText: 'Map from Esri.' }).waitFor();
        await screenshot('pending');
        await load.press('Enter');
        assert.equal(await canvas.count(), 1, 'initial activation can only create one map');
        await search.press('Enter');
        await waitForCondition(() => field.evaluate(node => node === document.activeElement), { description: 'focus in the open search field' });
        await loseGraphics(canvas);
        await page.getByText(/lost its WebGL connection/).waitFor();
        const keptSearchFocus = await field.evaluate(node => node === document.activeElement);
        await page.evaluate(() => window.bpbReleaseMapFrames());
        await page.getByRole('button', { name: 'Done with search' }).click();
        const retry = page.getByRole('button', { name: 'Retry map' });
        const beforeRetry = await layout(retry);
        await screenshot('error');
        await holdMapFrames(page);
        await retry.press('Enter');
        assert.equal(await retry.getAttribute('aria-disabled'), 'true');
        assert.equal(await retry.evaluate(node => node === document.activeElement), true);
        const retrying = await layout(retry);
        await screenshot('retrying');
        await retry.press('Enter');
        assert.equal(await canvas.count(), 1, 'retry activation can only create one map');
        await page.evaluate(() => window.bpbReleaseMapFrames());
        await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
        await screenshot('ready');
        assert.ok(sameLayout(before, pending), `Load map moved while starting (${before} → ${pending})`);
        assert.equal(keptSearchFocus, true, 'a graphics failure does not steal focus from search');
        assert.ok(sameLayout(beforeRetry, retrying), `Retry map moved while starting (${beforeRetry} → ${retrying})`);
        assert.deepEqual(await search.boundingBox(), searchBefore, 'the search trigger stays in place as tools become available');
    },
});

const searchPlacement = (field: Locator) => field.evaluate(input => {
    const id = input.getAttribute('aria-activedescendant')!;
    const title = document.getElementById(id)!.querySelector('strong')!.getBoundingClientRect();
    const list = document.querySelector('.place-search-list')!.getBoundingClientRect();
    const body = document.querySelector('.place-search-body')!.getBoundingClientRect();
    const workspace = document.querySelector('.map-workspace')!.getBoundingClientRect();
    const top = Math.max(0, workspace.top), bottom = Math.min(innerHeight, workspace.bottom);
    const box = input.getBoundingClientRect();
    return {
        fieldVisible: box.top >= top - .5 && box.bottom <= bottom + .5,
        titleVisible: title.top >= Math.max(list.top, body.top, top) - .5 && title.bottom <= Math.min(list.bottom, body.bottom, bottom) + .5,
    };
});

const compactSearch: DomCase = {
    name: 'keyboard search fits a very short window through selection, Back and Escape',
    viewport: { width: 390, height: 230 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
        const trigger = page.getByRole('button', { name: 'Search places or coordinates' });
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        const visibleFocus = async (target: Locator) => {
            await target.waitFor();
            await afterRender(page);
            const focus = await target.evaluate(node => {
                const box = node.getBoundingClientRect();
                return { focused: document.activeElement === node, top: box.top, bottom: box.bottom,
                    header: document.querySelector('.map-header')!.getBoundingClientRect().bottom, height: innerHeight };
            });
            assert.ok(focus.focused && focus.top >= focus.header && focus.bottom <= focus.height, target + ' focus ' + JSON.stringify(focus));
        };
        const inspect = page.getByRole('button', { name: 'Inspect point', exact: true });
        await inspect.press('Enter');
        await page.keyboard.press('Enter');
        await visibleFocus(page.locator('.point-panel h2'));
        await page.getByRole('button', { name: 'Close map location' }).press('Enter');
        await visibleFocus(inspect);
        const dot = page.locator('.map-peak-dot[data-peak-id="2296"]');
        await dot.waitFor();
        const point = (await dot.boundingBox())!;
        await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
        await visibleFocus(page.locator('.summit-name'));
        await trigger.focus();
        const before = await trigger.boundingBox();
        const canvasSize = () => page.locator('canvas.maplibregl-canvas').evaluate(canvas => [canvas.clientWidth, canvas.clientHeight]);
        const visibleMap = await canvasSize();
        const scroll = () => page.evaluate(() => [scrollY, document.querySelector('.map-workspace')!.scrollTop]);
        const initial = await scroll();
        await page.keyboard.press('Enter');
        await waitForCondition(() => field.evaluate(node => node === document.activeElement), { description: 'keyboard search field' });
        await page.keyboard.type('Mount');
        await page.getByRole('listbox', { name: 'Place suggestions' }).getByRole('option').nth(6).waitFor();
        for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowDown');
        await afterRender(page);
        const directory = process.env.BPB_VERIFY_ARTIFACTS;
        if (directory) await page.screenshot({ path: join(directory, `${context.engine}-compact-search.png`) });
        assert.deepEqual(await searchPlacement(field), { fieldVisible: true, titleVisible: true });
        assert.deepEqual(await scroll(), initial);
        assert.deepEqual(await canvasSize(), visibleMap, 'opening search preserves the map extent used by Search this area');
        const name = await page.locator('.place-search-option[aria-selected=true] strong').innerText();
        await page.keyboard.press('Enter');
        const heading = page.getByRole('heading', { name, exact: true });
        await heading.waitFor();
        await afterRender(page);
        if (directory) await page.screenshot({ path: join(directory, `${context.engine}-compact-details.png`) });
        const focusedAndVisible = await heading.evaluate(node => {
            const box = node.getBoundingClientRect(), rail = node.closest('aside')!.getBoundingClientRect();
            return document.activeElement === node && box.top >= Math.max(rail.top, 0) - .5
                && box.bottom <= Math.min(rail.bottom, innerHeight) + .5;
        });
        assert.ok(focusedAndVisible, 'the selected heading must receive focus inside the visible rail');
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.getByRole('button', { name: 'Back to results' }).evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('Enter');
        await waitForCondition(() => field.evaluate(node => node === document.activeElement), { description: 'return to the search results' });
        assert.deepEqual(await searchPlacement(field), { fieldVisible: true, titleVisible: true });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await field.waitFor({ state: 'hidden' });
        await afterRender(page);
        assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
        assert.deepEqual(await trigger.boundingBox(), before);
        assert.deepEqual(await scroll(), initial);
    },
};

const visibleSearchOptions: DomCase = {
    name: 'search stays above the readout and keeps keyboard options visible in a short sheet',
    viewport: { width: 1280, height: 800 },
    stub: { settings: { theme: 'dark' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
        const search = page.getByRole('button', { name: 'Search places or coordinates' });
        const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
        const close = page.getByRole('button', { name: 'Done with search' });
        const options = page.getByRole('listbox', { name: 'Place suggestions' }).getByRole('option');
        const screenshot = async (state: string) => {
            const directory = process.env.BPB_VERIFY_ARTIFACTS;
            if (directory) await page.screenshot({ path: join(directory, `${context.engine}-visible-search-${state}.png`) });
        };
        await page.locator('canvas.maplibregl-canvas').click({ button: 'right', position: { x: 116, y: 70 } });
        await page.getByRole('dialog', { name: 'Map location' }).waitFor();
        await search.click();
        await field.fill('Mount');
        await options.nth(6).waitFor();
        const overlap = await options.first().evaluate(option => {
            const readout = document.querySelector<HTMLElement>('.point-panel')!;
            const row = option.getBoundingClientRect(), panel = readout.getBoundingClientRect();
            const left = Math.max(row.left, panel.left), right = Math.min(row.right, panel.right);
            const top = Math.max(row.top, panel.top), bottom = Math.min(row.bottom, panel.bottom);
            if (!readout.inert || right <= left || bottom <= top) return null;
            // An inert element is excluded from hit testing even when painted on top.
            readout.inert = false;
            const paintedFirst = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
            readout.inert = true;
            return option.contains(paintedFirst);
        });
        assert.notEqual(overlap, null, 'the inert readout and the first suggestion overlap');
        await screenshot('desktop');
        await close.click();
        await page.getByRole('button', { name: 'Close map location' }).click();
        await page.setViewportSize({ width: 390, height: 420 });
        await search.click();
        await field.fill('Mount');
        await options.nth(6).waitFor();
        const scroll = () => page.evaluate(() => [scrollY, document.querySelector('.map-workspace')!.scrollTop]);
        const before = await scroll();
        for (let i = 0; i < 7; i++) await field.press('ArrowDown');
        await afterRender(page);
        const placement = await searchPlacement(field);
        const buttonsOverlap = await page.evaluate(() => {
            const top = [...document.querySelectorAll('.map-top-controls button, .map-top-controls select')].map(node => node.getBoundingClientRect());
            const bottom = [...document.querySelectorAll('.map-navigation button')].map(node => node.getBoundingClientRect());
            return top.some(a => a.width > 0 && bottom.some(b => b.width > 0
                && Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5
                && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5));
        });
        await screenshot('short');
        assert.deepEqual({ ...placement, searchAboveReadout: overlap }, { fieldVisible: true, titleVisible: true, searchAboveReadout: true },
            `search must paint on top and keep the keyboard option visible (${JSON.stringify(placement)})`);
        assert.deepEqual(await scroll(), before, 'arrow navigation scrolls only inside the search panel');
        assert.equal(await field.evaluate(node => node === document.activeElement), true);
        assert.equal(buttonsOverlap, false, 'the short search sheet leaves room for the controls above and below the map');
        await page.setViewportSize({ width: 390, height: 360 });
        await field.press('ArrowUp');
        await afterRender(page);
        assert.equal(await search.isVisible(), false, 'search occupies the workspace below the combined minimum height');
        assert.deepEqual(await searchPlacement(field), { fieldVisible: true, titleVisible: true });
        await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
        await page.setViewportSize({ width: 390, height: 390 });
        await field.press('ArrowDown');
        await afterRender(page);
        assert.deepEqual(await searchPlacement(field), { fieldVisible: true, titleVisible: true });
    },
};

// The point panel's Stats for nerds on the real renderer: MapLibre's zoom plus
// one, live through 2D and 3D, with one Escape for each surface.
const statsForNerds = (narrow: boolean): DomCase => ({
    name: 'Stats for nerds follows the map zoom in 2D and 3D' + (narrow ? ' at 320 px' : ''),
    viewport: narrow ? { width: 320, height: 700 } : { width: 1280, height: 800 },
    stub: { settings: { theme: narrow ? 'dark' : 'light' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await page.route('https://tiles.mapterhorn.com/**', route => {
            const tile = /\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(new URL(route.request().url()).pathname);
            return tile ? route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp',
                body: syntheticDemWebp(+tile[1], +tile[2], +tile[3]) }).catch(() => {}) : route.fulfill({ status: 404, body: '' });
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.locator('.map-peak-dot[data-peak-id="2296"]').waitFor();
        const canvas = page.locator('canvas.maplibregl-canvas'), panel = page.getByRole('region', { name: 'Stats for nerds' });
        const button = page.getByRole('button', { name: 'Stats for nerds' }), zoom = panel.locator('strong');
        const row = (id: string) => panel.locator(`[data-stat="${id}"] dd`).textContent();
        const value = async () => Number(await zoom.textContent());
        // The page resizes the canvas from a ResizeObserver, after the list or a sheet
        // has already changed its container, so read it once it fills the container.
        const settledExtent = async () => (await waitForCondition(() => canvas.evaluate(node => {
            const host = node.closest('.map-canvas')!;
            return { canvas: [node.clientWidth, node.clientHeight], host: [host.clientWidth, host.clientHeight] };
        }), { description: 'the map canvas fills its container', isReady: ({ canvas: [width, height], host }) => width === host[0] && height === host[1] })).canvas;
        const shot = async (state: string) => {
            const directory = process.env.BPB_VERIFY_ARTIFACTS;
            if (directory) await page.screenshot({ path: join(directory, `${context.engine}-stats-${narrow ? 'narrow' : 'desktop'}-${state}.png`) });
        };
        // Clear of every control, inside the map.
        const placed = async (state: string) => {
            await afterRender(page);
            const covered = await panel.evaluate(node => {
                const box = node.getBoundingClientRect(), map = document.querySelector('.map-canvas')!.getBoundingClientRect();
                const outside = box.left < map.left || box.right > map.right || box.top < map.top || box.bottom > map.bottom;
                return [...outside ? ['map edge'] : [], ...[...document.querySelectorAll('.map-top-controls > *, .map-navigation, .map-attribution, .point-panel')].filter(item => {
                    const other = item.getBoundingClientRect();
                    return other.width > 0 && box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top;
                }).map(item => item.className)];
            });
            assert.deepEqual(covered, [], state);
        };
        await afterRender(page);
        const size = await settledExtent();
        await canvas.focus();
        await page.keyboard.press('Shift+F10');
        await button.waitFor();
        assert.equal(await button.getAttribute('aria-pressed'), 'false');
        await shot('menu');
        const label = /^Zoom (\d+\.\d\d)$/.exec((await page.locator('.point-stats > :last-child').textContent())!);
        assert.ok(label, 'the button shows the zoom');
        await page.keyboard.press('Tab');
        await button.focus();
        const requests: string[] = [];
        page.on('request', request => requests.push(request.url()));
        await page.keyboard.press('Enter');
        await panel.waitFor();
        assert.equal(await page.locator('.point-panel').count(), 0, 'Stats replaces the point panel');
        assert.equal(await panel.getByRole('button', { name: narrow ? /stats$/ : 'Collapse stats' }).first().evaluate(node => node === document.activeElement), true);
        assert.equal(await zoom.textContent(), label[1]);
        assert.deepEqual(await settledExtent(), size); await afterRender(page); assert.deepEqual(requests, [], 'opening Stats requests nothing');
        await placed('opening in 2D'); await shot('2d');
        if (await panel.getByRole('button', { name: 'Expand stats' }).count()) { await panel.getByRole('button', { name: 'Expand stats' }).click(); await placed('expanded on a narrow map'); await shot('2d-expanded'); }
        assert.equal(await row('renderer'), 'MapLibre'); assert.equal(await row('status'), 'Off'); assert.equal(await row('source'), 'AWS Terrain Tiles');
        assert.equal(await row('size'), size.map(length => length.toLocaleString('en-US')).join(' × ') + ' px');
        assert.equal(Number(await row('camera')) + 1, await value(), 'raw camera zoom is one lower');
        const start = await value();
        await page.getByRole('button', { name: 'Zoom in' }).click();
        await waitForCondition(async () => await value() === start + 1, { description: 'Stats follows Zoom in' });

        await page.getByRole('button', { name: 'Show 3D terrain' }).click();
        await page.getByRole('dialog', { name: 'Turn on 3D maps?' }).getByRole('button', { name: 'Enable and open 3D' }).click();
        await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
        await waitForCondition(async () => await row('renderer') === 'MapLibre · 3D' && !/^0° /.test(await row('angle') ?? ''), { description: 'tilted 3D view' });
        await canvas.press('Shift+ArrowRight');
        await waitForCondition(async () => !/ 0°$/.test(await row('angle') ?? ''), { description: 'Stats follows rotation' });
        await placed('3D'); await shot('3d');
        await canvas.focus(); await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'detached' });
        assert.equal(await page.getByRole('button', { name: 'Switch to 2D' }).count(), 1, 'the first Escape closes only Stats');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Show 3D terrain' }).waitFor();

        // Touch and pointer: Inspect point, then the same button turns Stats off.
        const inspect = page.getByRole('button', { name: 'Inspect point' });
        await inspect.click(); await canvas.click({ position: { x: Math.round(size[0] / 2), y: Math.round(size[1] / 2) } });
        await button.click(); await panel.waitFor(); await placed('after Inspect point');
        await inspect.click(); await canvas.click({ position: { x: Math.round(size[0] / 2), y: Math.round(size[1] / 2) } });
        assert.equal(await button.getAttribute('aria-pressed'), 'true'); await shot('pressed');
        await button.click(); await panel.waitFor({ state: 'detached' });
    },
});

const sunFollowsMap: DomCase = {
    name: 'Sun & Moon dial turns with the 3D map and returns to north with it',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await page.route('https://tiles.mapterhorn.com/**', route => {
            const tile = /\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(new URL(route.request().url()).pathname);
            return tile ? route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp',
                body: syntheticDemWebp(+tile[1], +tile[2], +tile[3]) }).catch(() => {}) : route.fulfill({ status: 404, body: '' });
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        const rainier = page.locator('button[data-peak-id="2296"]');
        await rainier.click();
        const card = page.locator('.map-sun-card');
        await card.locator('.bpb-sun-calculator__toggle').click();
        await card.locator('.bpb-sun-calculator__panel').waitFor();
        // Turns relative to north; Sun and Moon keep their offset from it.
        const dial = () => card.evaluate(root => {
            const turn = (selector: string) => Number(/rotate\((-?[\d.]+)deg\)/.exec(root.querySelector<HTMLElement>(selector)!.style.transform)?.[1]);
            const wrap = (angle: number) => Math.round(((angle % 360) + 360) % 360 * 100) / 100 % 360;
            const north = turn('.bpb-sun-calculator__cardinal[data-azimuth="0"]');
            return { north: wrap(north), sun: wrap(turn('.bpb-sun-calculator__sun') - north), moon: wrap(turn('.bpb-sun-calculator__moon-marker') - north),
                text: root.querySelector('.bpb-sun-calculator__reading')!.textContent };
        });
        const needle = () => page.locator('.map-compass-needle').evaluate(node =>
            Math.round(((Number(/rotate\((-?[\d.]+)deg\)/.exec((node as SVGElement).style.transform)?.[1]) % 360) + 360) % 360 * 100) / 100 % 360);
        // The dial paints a frame after the needle, so compare them once both rest.
        const matches = async (turned: boolean, description: string) => {
            let last: unknown;
            await waitForCondition(async () => {
                const pair = { needle: await needle(), dial: (await dial()).north };
                last = pair;
                return Math.abs(pair.needle - pair.dial) < .05 && (pair.dial !== 0) === turned;
            }, { description }).catch(error => { throw new Error(`${description}: ${JSON.stringify(last)}`, { cause: error }); });
        };
        await waitForCondition(async () => (await dial()).north === 0, { description: 'a flat map draws the dial north-up' });
        const flat = await dial();
        const sameSky = async (message: string) => {
            const now = await dial();
            assert.ok(Math.abs(now.sun - flat.sun) < .05 && Math.abs(now.moon - flat.moon) < .05, `${message}: ${JSON.stringify({ flat, now })}`);
            assert.equal(now.text, flat.text, message);
        };
        await page.getByRole('button', { name: 'Show 3D terrain' }).click();
        await page.getByRole('dialog', { name: 'Turn on 3D maps?' }).getByRole('button', { name: 'Enable and open 3D' }).click();
        await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
        const canvas = page.locator('canvas.maplibregl-canvas');
        await canvas.press('Shift+ArrowRight');
        await matches(true, 'the dial follows a turned map');
        await sameSky('Sun and Moon turn with north and keep their true directions');
        const directory = process.env.BPB_VERIFY_ARTIFACTS;
        if (directory) {
            await card.evaluate(root => Promise.allSettled(root.getAnimations({ subtree: true }).map(animation => animation.finished)));
            await page.screenshot({ path: join(directory, `${context.engine}-standalone-sun-turned.png`) });
        }

        // A card opened while the map is already turned starts at its bearing.
        await page.getByRole('button', { name: 'Peaks in view', exact: true }).click();
        await card.waitFor({ state: 'detached' });
        await rainier.click();
        await matches(true, 'a new card starts at the map bearing');

        await page.getByRole('button', { name: 'Reset north' }).click();
        await matches(false, 'Reset north returns the dial to north');
        await canvas.press('Shift+ArrowLeft');
        await matches(true, 'the dial follows a turn the other way');
        await page.getByRole('button', { name: 'Switch to 2D' }).click();
        await matches(false, 'the flat map returns the dial to north');

        await page.getByRole('button', { name: 'Show 3D terrain' }).click();
        await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
        await canvas.press('Shift+ArrowRight');
        await matches(true, 'the dial turns again before graphics stop');
        await loseGraphics(canvas);
        await page.getByRole('button', { name: 'Retry map' }).waitFor();
        await waitForCondition(async () => (await dial()).north === 0, { description: 'a stopped map leaves the dial north-up' });
    },
};

const outdoorSearchCases = [offlineSearch(false), offlineSearch(true), coldPlaceSearch, visibleSearchOptions, compactSearch, onlinePlaceSearch('desktop'), onlinePlaceSearch('narrow'),
    onlinePlaceSearch('enlarged'), ...placeServiceCases];

const delayedMapSettings = (narrow: boolean): DomCase => ({
    name: 'saved basemap disclosure waits for preferences before Load map' + (narrow ? ' at 200% text' : ''),
    viewport: narrow ? { width: 390, height: 790 } : { width: 1280, height: 800 },
    stub: {
        settings: { rememberMapLayer: true, mapLastLayer: 'L_AI', theme: narrow ? 'dark' : 'light' },
        local: { bpbDeviceSettings: { schemaVersion: 1, settings: { rememberedAscentMaptoolkit: true } } },
    },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await page.addInitScript(() => {
            document.addEventListener('readystatechange', () => {
                const local = chrome.storage.local, get = local.get.bind(local);
                const held = new Promise<void>(resolve => { window.bpbReleaseMapSettings = resolve; });
                local.get = (async (...args: Parameters<typeof get>) => { await held; return get(...args); }) as typeof get;
            }, { once: true });
        });
        await context.open('/dist/map/peak-map.html');
        const load = page.getByRole('button', { name: 'Load map' });
        if (narrow) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await load.focus();
        const layout = () => load.evaluate(button => {
            const card = button.closest('.map-start-card')!;
            return [button, card, card.querySelector('h2')!].map(el => {
                const r = el.getBoundingClientRect();
                return [r.x, r.y, r.width, r.height];
            }).concat([[scrollY, card.parentElement!.scrollTop]]);
        });
        const before = await layout();
        const screenshot = async (phase: string) => {
            const directory = process.env.BPB_VERIFY_ARTIFACTS;
            if (directory) await page.screenshot({ path: join(directory, `${context.engine}-saved-${narrow ? 'narrow' : 'desktop'}-${phase}.png`) });
        };
        await screenshot('pending');
        await load.press('Enter');
        await afterRender(page);
        assert.equal(await page.locator('canvas.maplibregl-canvas').count(), 0, 'no default map before the saved choice is known');
        assert.equal(await load.getAttribute('aria-disabled'), 'true');
        await page.evaluate(() => window.bpbReleaseMapSettings());
        await page.getByRole('status').filter({ hasText: 'Maptoolkit and Mapterhorn' }).waitFor();
        assert.equal(await load.getAttribute('aria-disabled'), 'false');
        assert.equal(await load.evaluate(node => node === document.activeElement), true);
        assert.deepEqual(await layout(), before);
        await screenshot('ready');
    },
});

const reselectUnavailableMap = (limited: boolean): DomCase => ({
    name: 'reselecting the previous basemap respects ' + (limited ? 'its provider cooldown' : 'missing coverage'),
    viewport: { width: 1280, height: 800 },
    stub: { settings: { rememberMapLayer: true, mapLastLayer: 'L_AG' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.locator('#bpb-map-viewport[data-basemap=L_AG]').waitFor();
        // Another tab saved a newer preference. Move well outside the loaded tiles.
        await page.evaluate(() => chrome.storage.sync.set({ bpbSettings: { rememberMapLayer: true, mapLastLayer: 'L_OT' } }));
        const headers = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After', 'retry-after': '120' };
        let requests = 0;
        await page.route('https://services.arcgisonline.com/**/World_Topo_Map/**', route => {
            requests++;
            return route.fulfill({ status: limited ? 429 : 503, body: '', headers });
        });
        await page.route('https://services.arcgisonline.com/**/World_Imagery/**', route => route.fulfill({ status: 503, body: '', headers }));
        await page.getByRole('button', { name: 'Search places or coordinates' }).click();
        await page.getByRole('combobox', { name: 'Search places or coordinates' }).fill('Mount Everest');
        await page.getByRole('option', { name: /^Mount Everest Mountain/ }).first().click();
        const message = limited ? 'Map service is busy.' : 'Esri Topographic unavailable.';
        const notice = page.getByText(message, { exact: true });
        await notice.waitFor({ timeout: 18000 });
        const picker = page.getByRole('combobox', { name: 'Base map' });
        await picker.selectOption('L_AI');
        await page.getByText('Esri Satellite unavailable.', { exact: true }).waitFor({ timeout: 18000 });
        const before = requests;
        await picker.selectOption('L_AG');
        await page.getByText('Loading base map…', { exact: true }).waitFor({ state: 'hidden', timeout: 18000 });
        await afterRender(page);
        assert.deepEqual({ warning: await notice.isVisible(), saved: await rememberedBasemap(page) }, { warning: true, saved: 'L_OT' });
        assert.equal(await page.getByRole('button', { name: 'Retry map' }).getAttribute('aria-disabled'), String(limited));
        if (limited) assert.equal(requests, before, 'reselecting a busy provider does not send new tile requests');
        else assert.ok(requests > before, 'a previous map without coverage gets a fresh load');
    },
});

// Solid blue snow over yellow avalanche zones: the pixels say which is on top.
const arrangeOverlays: DomCase = {
    name: 'moving an overlay changes what covers what, asks to save it, and keeps focus as a load settles',
    viewport: { width: 1280, height: 800 },
    async run(context) {
        const { page } = context, cors = { 'access-control-allow-origin': '*' };
        await prepare(context);
        const blue = Buffer.from(await page.evaluate(() => { const tile = document.createElement('canvas'); tile.width = tile.height = 256; const draw = tile.getContext('2d')!; draw.fillStyle = '#0000ff'; draw.fillRect(0, 0, 256, 256); return tile.toDataURL().split(',')[1]; }), 'base64');
        await page.route('https://mapservices.weather.noaa.gov/**', route => {
            const { pathname } = new URL(route.request().url());
            return route.fulfill(pathname.endsWith('/export') ? { headers: cors, contentType: 'image/png', body: blue }
                : { headers: cors, contentType: 'application/json', body: JSON.stringify(pathname.endsWith('/legend') ? snowDepthLegend() : snowDepthCatalogue()) });
        });
        let release = () => {}; const held = new Promise<void>(resolve => { release = resolve; });
        await page.route(/^https:\/\/api\.avalanche\.(?:ca|org)\//, async route => {
            await held; const reply = avalancheReply(new URL(route.request().url()).pathname.split('/').at(-1)!, 'complete');
            await route.fulfill({ status: reply.status, headers: cors, contentType: 'application/json', body: reply.body }).catch(() => {});
        });
        await context.open('/dist/map/peak-map.html');
        await page.getByRole('button', { name: 'Load map' }).click(); await page.locator('[data-basemap=L_AG]').waitFor();
        await page.locator('.bpb-layers-trigger').click();
        const row = (id: string) => page.locator(`.bpb-layers-row[data-layer=${id}]`), focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
        await row('avalanche').getByRole('checkbox').check(); await row('avalanche').getByRole('button', { name: 'Loading' }).focus();
        release(); await row('avalanche').getByText('2 Moderate').waitFor(); assert.match(await focused(), /^Adjust Avalanche forecasts/, 'focus moves on when the word goes away');
        for (const id of ['avalanche', 'snow']) {
            if (id === 'snow') await row(id).getByRole('checkbox').check();
            await row(id).locator('.bpb-layers-disclosure').click(); await page.locator(`[data-overlay=${id}]`).getByRole('slider').press('End');
        }
        const canvas = page.locator('canvas.maplibregl-canvas');
        const shares = async () => page.evaluate(async data => {
            const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
            const surface = new OffscreenCanvas(image.width, image.height), draw = surface.getContext('2d')!; draw.drawImage(image, 0, 0);
            const pixels = draw.getImageData(0, 0, image.width, image.height).data; let blueCount = 0;
            for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 2] > 200 && pixels[i] < 60 && pixels[i + 1] < 60) blueCount++;
            return blueCount / (pixels.length / 4);
        }, (await canvas.screenshot()).toString('base64'));
        const above = await waitForCondition(shares, { description: 'snow covering the zones', timeoutMs: 15000, isReady: share => share > .5 });
        await page.locator('.bpb-layers-edit').click(); await row('avalanche').locator('.bpb-layers-grip').press('Home');
        await waitForCondition(shares, { description: 'zones covering the snow', timeoutMs: 10000, isReady: share => share < above - .3 });
        const asked = await page.evaluate(() => (globalThis as unknown as { __bpbDomTier: { messages: { type?: string; order?: string[] }[] } }).__bpbDomTier.messages.filter(message => message.type === 'CUSTOM_OVERLAYS_ARRANGE'));
        assert.deepEqual(asked, [{ type: 'CUSTOM_OVERLAYS_ARRANGE', order: ['strava', 'avalanche', 'slope', 'snow', 'cell', 'land', 'sentinel'] }],
            'real input in the menu lets the order be saved, and Strava keeps its place while its switch is off');
        // This tier's idle worker does not confirm the save.
        await page.getByText('Order not saved').waitFor(); assert.equal(await focused(), 'Move Avalanche forecasts, 1 of 6');
        await page.getByRole('button', { name: 'Done' }).click();
        const field = page.getByRole('searchbox', { name: 'Search overlays' }); await field.fill('snow');
        await field.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })));
        assert.equal(await field.inputValue(), 'snow', 'Escape while composing text belongs to the keyboard');
    },
};

const avalancheZones = (narrow: boolean): DomCase => ({
    name: 'avalanche zones, ratings and forecast links work in 2D and 3D from one load' + (narrow ? ' at 200% text' : ''),
    viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    stub: { settings: { enable3dMap: true, theme: narrow ? 'dark' : 'light' } },
    async run(context) {
        const { page } = context;
        await prepare(context);
        const cors = { 'access-control-allow-origin': '*' };
        await page.route('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', route => route.fulfill({ headers: cors, contentType: 'image/png', body: slopePng(steepTerrain()) }));
        await page.route('https://tiles.mapterhorn.com/**', route => {
            const tile = /\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(new URL(route.request().url()).pathname);
            return tile ? route.fulfill({ headers: cors, contentType: 'image/webp', body: syntheticDemWebp(+tile[1], +tile[2], +tile[3]) }) : route.fulfill({ status: 404, body: '' });
        });
        let mode = 'avalanche-error', requests = 0, release = () => {}, held: Promise<void> | null = null;
        await page.route(/^https:\/\/api\.avalanche\.(?:ca|org)\//, async route => {
            const url = new URL(route.request().url()); requests++; assert.equal(url.search, '', 'a forecast request carries no location');
            await held;
            const reply = avalancheReply(url.pathname.split('/').at(-1)!, mode);
            await route.fulfill({ status: reply.status, headers: cors, contentType: 'application/json', body: reply.body }).catch(() => {});
        });
        await context.open('/dist/map/peak-map.html');
        if (narrow) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.locator('[data-basemap=L_AG]').waitFor();
        const canvas = page.locator('canvas.maplibregl-canvas'), row = page.locator('.bpb-layers-row[data-layer=avalanche]'), overlays = page.locator('.bpb-layers-trigger');
        const shot = async (label: string) => { if (process.env.BPB_VERIFY_ARTIFACTS) await page.screenshot({ path: join(process.env.BPB_VERIFY_ARTIFACTS, `${context.engine}-avalanche-${narrow ? 'narrow' : 'wide'}-${label}.png`) }); };
        // Canvas pixels as the browser composites them, without the page's own chrome.
        const yellow = async () => {
            const encoded = (await canvas.screenshot()).toString('base64');
            return page.evaluate(async data => {
                const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
                const surface = new OffscreenCanvas(image.width, image.height), draw = surface.getContext('2d')!; draw.drawImage(image, 0, 0);
                const pixels = draw.getImageData(0, 0, image.width, image.height).data; let count = 0;
                for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 150 && pixels[i + 1] > 140 && pixels[i] - pixels[i + 2] > 60) count++;
                return count / (pixels.length / 4);
            }, encoded);
        };
        const before = await yellow(); assert.equal(requests, 0, 'an off layer requests nothing');
        await overlays.click();
        const box = page.getByRole('checkbox', { name: 'Avalanche forecasts', exact: true }), detail = page.getByRole('region', { name: 'Avalanche forecasts settings' });
        await box.check(); await row.getByText('Couldn’t load').waitFor(); assert.equal(requests, 4);
        await row.getByRole('button', { name: 'Couldn’t load' }).click();
        const retry = detail.getByRole('button', { name: 'Retry' }), legend = detail.locator('.bpb-layers-legend'), slider = detail.getByRole('slider');
        const places = (...parts: Locator[]) => Promise.all(parts.map(async part => { const area = (await part.boundingBox())!; return [area.x, area.y, area.width, area.height]; }));
        // Whole pixels: enlarged text lands on fractions that settle either way.
        const unmoved = (now: number[][], then: number[][], what: string) => assert.ok(now.every((area, i) => area.every((value, j) => Math.abs(value - then[i][j]) <= 1)), `${what}: ${JSON.stringify({ now, then })}`);
        await retry.scrollIntoViewIfNeeded(); const failed = await places(row, slider, legend, retry); await shot('error');
        // Held open, so the readout's reserved space can be measured.
        mode = 'complete'; held = new Promise(resolve => { release = resolve; });
        await retry.click(); await detail.getByText('Loading avalanche forecasts…').waitFor(); unmoved(await places(row, slider, legend, retry), failed, 'loading moves no control');
        await overlays.click();
        const point = page.getByRole('dialog', { name: 'Map location' }), at = await canvas.boundingBox(), spot = { x: at!.width / 2 + 24, y: at!.height / 2 + 60 };
        const inspect = async () => { await canvas.click({ button: 'right', position: spot }); await point.waitFor(); };
        await inspect(); await point.getByText('Loading avalanche forecast…').waitFor(); await point.locator('.elevation-values strong', { hasText: '≈' }).waitFor();
        const waiting = await point.boundingBox(); release(); held = null;
        const link = point.getByRole('link', { name: /^Avalanche forecast: West Slopes South, 2\sModerate · until .+ Opens in a new tab\.$/ }); await link.waitFor();
        assert.deepEqual(await point.boundingBox(), waiting, 'a late forecast fills the space held for it');
        assert.deepEqual(await link.evaluate(node => { const a = node as HTMLAnchorElement; return [a.href, a.target, a.rel, a.getBoundingClientRect().height >= 44, a.scrollWidth <= a.clientWidth]; }), ['https://nwac.us/forecasts/avalanche/stevens-pass', '_blank', 'noopener noreferrer', true, true]);
        await shot('readout');
        // Enlarged text must not push the rating under the actions below it. Its
        // expiry can wrap, depending on the time of day.
        assert.equal(await link.locator('.bpb-map-location-link-detail').evaluate(node => { const range = document.createRange(); range.selectNodeContents(node.querySelector('span')!); const line = range.getClientRects()[0]; return line.bottom <= innerHeight && node.contains(document.elementFromPoint(line.left + 4, line.bottom - 4)); }), true, 'the rating is visible without scrolling');
        await point.getByRole('button', { name: 'Close map location' }).click();
        await inspect(); assert.equal(await link.count(), 1, 'a loaded forecast answers at once'); await point.getByRole('button', { name: 'Close map location' }).click();
        await overlays.click(); await row.getByText('2 Moderate').waitFor(); assert.match(await row.innerText(), /Map center/);
        await row.locator('.bpb-layers-disclosure').click(); await detail.getByText(/^Map center: 2\sModerate until /).waitFor();
        assert.equal(await detail.getByRole('link', { name: 'West Slopes South forecast' }).getAttribute('href'), 'https://nwac.us/forecasts/avalanche/stevens-pass');
        assert.deepEqual(await page.locator('.bpb-layers-panel').evaluate(panel => [...panel.querySelectorAll('[data-layer=avalanche] *, [data-overlay=avalanche] *')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline' && !node.closest('.bpb-layers-value-label')).map(node => node.className)), [], 'the row and its details fit');
        await slider.scrollIntoViewIfNeeded(); await slider.focus(); const steady = await places(slider, legend); await slider.press('Home'); assert.equal(await slider.inputValue(), '0'); unmoved(await places(slider, legend), steady, 'the slider stays put at 0%');
        await detail.getByRole('slider').press('End'); await shot('panel'); await overlays.click();
        assert.deepEqual(await page.locator('.map-attribution a').evaluateAll(links => links.map(node => (node as HTMLAnchorElement).textContent).filter(text => /Avalanche/.test(text ?? ''))), ['Avalanche Canada', 'Avalanche.org']);
        const flat = await waitForCondition(yellow, { description: '2D zone pixels', timeoutMs: 10000, isReady: share => share > before + .3 }); await shot('2d');
        const consent = page.getByRole('dialog', { name: 'Turn on 3D maps?' });
        await page.getByRole('button', { name: 'Show 3D terrain' }).click();
        if (await consent.isVisible()) await consent.getByRole('button', { name: 'Enable and open 3D' }).click();
        await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
        const draped = await waitForCondition(yellow, { description: '3D zone pixels', timeoutMs: 15000, isReady: share => share > before + .3 }); await shot('3d');
        await inspect(); await link.waitFor(); await point.getByRole('button', { name: 'Close map location' }).click();
        // Slope shading owns the fill where it draws.
        await overlays.click(); await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).check();
        await page.locator('.bpb-layers-disclosure[aria-label^="Adjust Avalanche forecasts"]').click(); await detail.getByText(/Slope angle is on, so zones show as outlines only/).waitFor();
        await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck(); await box.uncheck(); await overlays.click();
        await waitForCondition(yellow, { description: 'turning off removes the pixels', timeoutMs: 10000, isReady: share => share < before + .05 });
        await page.getByRole('button', { name: 'Switch to 2D' }).click(); await page.getByRole('button', { name: 'Show 3D terrain' }).waitFor();
        // An open readout must not keep a rating the map has already dropped.
        await overlays.click(); await box.check(); await overlays.click();
        if (!narrow) {
            // A selected peak is rated instead of the map center.
            const dot = (await page.locator('.map-peak-dot[data-peak-id="2296"]').boundingBox())!;
            await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2); await page.locator('.summit-name').waitFor();
            await overlays.click(); await row.getByText('Summit:').waitFor(); assert.match(await row.innerText(), /Summit:\s+2 Moderate/); await overlays.click();
        }
        await inspect();
        await page.waitForFunction(() => document.activeElement?.tagName === 'H2'); await link.focus();
        assert.equal(requests, 8, `one load, one Retry and no request for 3D: ${JSON.stringify({ before, flat, draped })}`);
        mode = 'avalanche-error';
        await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 3 * 86400000; document.dispatchEvent(new Event('visibilitychange')); });
        const expired = point.getByRole('link', { name: /^Avalanche forecast: West Slopes South, Forecast expired/ }); await expired.waitFor();
        assert.match(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''), /^Avalanche forecast: West Slopes South/, 'the replaced link keeps focus');
    },
});

const cellCoverage = (narrow: boolean): DomCase => ({
    name: `cell coverage choices, one failed carrier and point readings${narrow ? ' at narrow enlarged text' : ''}`,
    viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    async run(context) {
        const { page } = context;
        await prepare(context);
        const masks = new Map<string, Buffer>();
        let failing = 'tmo'; const requests: string[] = [];
        await page.route('https://tiles.arcgis.com/**', async route => {
            const id = cellCarrierOf(route.request().url())!; requests.push(id);
            await route.fulfill({ status: id === failing ? 404 : 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: id === failing ? '' : masks.get(id) }).catch(() => {});
        });
        await context.open('/dist/map/peak-map.html');
        for (const { id, source } of CELL_CARRIERS) masks.set(id, Buffer.from(await page.evaluate(({ color, clear }) => {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
            const ink = canvas.getContext('2d')!; ink.fillStyle = `rgb(${color.join(',')})`; if (!clear) ink.fillRect(0, 0, 256, 256);
            return canvas.toDataURL().split(',')[1];
        }, { color: [...source], clear: id === 'vzw' }), 'base64'));
        if (narrow) await page.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
        await page.getByRole('button', { name: 'Load map' }).click();
        await page.locator('[data-basemap=L_AG]').waitFor();
        await page.getByRole('button', { name: 'Refresh live peaks' }).waitFor();
        await page.getByRole('button', { name: 'Overlays' }).click();
        await page.getByRole('checkbox', { name: 'Cell coverage, experimental', exact: true }).check();
        await page.getByRole('button', { name: /^Adjust Cell coverage/ }).click();
        const detail = page.getByRole('region', { name: 'Cell coverage settings' }), row = page.locator('.bpb-layers-row[data-layer=cell]');
        assert.equal(await row.locator('.bpb-experimental-inline').getAttribute('title'), 'Experimental: may change or be removed');
        assert.equal(await detail.getByText('Experimental', { exact: true }).count(), 1); assert.equal(await page.locator('.bpb-layers-panel .bpb-experimental-info').count(), 0, 'a store install shows no registry entry');
        const boxes = () => detail.evaluate(element => { const top = element.getBoundingClientRect().top; return ['[data-carrier=att]', '[data-carrier=vzw]', 'input[type=range]', '.bpb-layers-feedback', '.map-layer-source'].map(part => {
            const box = element.querySelector(part)!.getBoundingClientRect(); return [box.top - top, box.height].map(Math.round); }); });
        await detail.getByText('T-Mobile coverage didn’t load.').waitFor();
        await row.getByText('Partly loaded').waitFor();
        const before = await boxes();
        failing = ''; await detail.getByRole('button', { name: 'Retry' }).click();
        await row.getByText('3 carriers').waitFor(); assert.deepEqual(await boxes(), before, 'recovery moves nothing in the panel');
        await detail.getByRole('button', { name: 'Only T-Mobile' }).click(); await row.getByText('T-Mobile').waitFor();
        assert.deepEqual(await detail.getByRole('checkbox').evaluateAll(items => items.map(item => (item as HTMLInputElement).checked)), [false, true, false]);
        await detail.getByRole('checkbox', { name: 'T-Mobile' }).uncheck(); await detail.getByText('Choose a carrier to show coverage.').waitFor();
        assert.deepEqual(await boxes(), before, 'an empty choice moves nothing in the panel');
        for (const { label } of CELL_CARRIERS) await detail.getByRole('checkbox', { name: label }).check();
        await row.getByText('3 carriers').waitFor();
        assert.equal(await page.locator('.bpb-layers-panel').evaluate(panel => panel.scrollWidth > panel.clientWidth), false);
        if (process.env.BPB_VERIFY_ARTIFACTS) await page.screenshot({ path: join(process.env.BPB_VERIFY_ARTIFACTS, `${context.engine}-cell-${narrow ? 'narrow' : 'wide'}.png`) });
        await page.getByRole('button', { name: 'Overlays' }).click();
        const map = (await page.locator('canvas.maplibregl-canvas').boundingBox())!;
        await page.mouse.click(map.x + map.width * 0.6, map.y + map.height * 0.35, { button: 'right' });
        const point = page.getByRole('dialog', { name: 'Map location' }); await point.waitFor();
        await point.getByText('4G LTE, 2021').waitFor(); await point.getByText('Not reported').waitFor();
        assert.equal(await point.getByText('Reported', { exact: true }).count(), 2, 'AT&T and T-Mobile report here, Verizon does not');
        if (process.env.BPB_VERIFY_ARTIFACTS) await page.screenshot({ path: join(process.env.BPB_VERIFY_ARTIFACTS, `${context.engine}-cell-point-${narrow ? 'narrow' : 'wide'}.png`) });
        if (narrow) return;
        // Back from the page cache, the overlay waits for its switch to be read again.
        await page.evaluate(() => {
            const local = chrome.storage.local, get = local.get.bind(local);
            dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            const held = new Promise<void>(resolve => { Object.assign(window, { answerSettings: resolve }); });
            local.get = (async (keys: string[]) => { await held; return get(keys); }) as unknown as typeof local.get;
        });
        await afterRender(page); requests.length = 0;
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
        // Tiles drawn before may come from memory, so move to ones that cannot.
        for (let step = 0; step < 2; step++) await page.getByRole('button', { name: 'Zoom out' }).click();
        await page.waitForTimeout(800); assert.deepEqual(requests, [], 'no coverage is requested on an old switch');
        await page.evaluate(() => (window as unknown as { answerSettings(): void }).answerSettings());
        await waitForCondition(async () => requests.length > 0, { description: 'coverage returns once the switch is read' });
    },
});

export const standaloneGpuSuite = defineDomSuite({
    name: 'standalone peak map GPU',
    cases: mapOn(atDefaultStart([cellCoverage(false), cellCoverage(true), delayedMapSettings(false), delayedMapSettings(true), pointForecast(false), graphicsActions(false), graphicsActions(true), locateOnHardware, sunFollowsMap, coveredDots, summitDots, webGlDenial, statsForNerds(false), statsForNerds(true), arrangeOverlays, avalancheZones(false), avalancheZones(true), liveSupplement(false), liveSupplement(true), liveSupplement(true, true), savedLiveAreas, ...outdoorSearchCases, {
        name: 'native overlay choices, exact search inspections and coverage reset',
        viewport: { width: 1280, height: 800 },
        stub: { settings: { rememberMapLayer: true, mapLastLayer: 'L_XX' } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await page.route('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', route => route.fulfill({status:503,body:''}));
            await page.route('https://elevation.nationalmap.gov/**', route => route.fulfill({
                status: 503, headers: { 'access-control-allow-origin': '*' }, body: '',
            }));
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            const rainier = page.locator('button[data-peak-id="2296"]');
            await rainier.click();
            const picker = page.getByRole('combobox', { name: 'Base map' });
            assert.deepEqual(await picker.locator('option').allTextContents(),
                ['Esri Topographic', 'Esri Satellite', 'OpenTopoMap', 'Maptoolkit Hiking']);
            assert.equal(await picker.inputValue(), 'L_AG', 'a retired saved layer opens on Esri Topographic');
            const overlays = page.locator('.bpb-layers-trigger');
            await overlays.click();
            assert.deepEqual(await page.locator('.bpb-layers-row:not([hidden])').evaluateAll(rows =>
                rows.map(row => (row as HTMLElement).dataset.layer)), ['snotel', 'wildfire', 'slope', 'snow', 'cell', 'land', 'avalanche', 'sentinel'],
            'the experimental Strava heatmap is not offered until its switch is on');
            await page.getByRole('link', { name: 'Add custom layer…' }).waitFor();
            const slope = page.getByRole('checkbox', { name: 'Slope angle', exact: true });
            await slope.check();
            await page.locator('[data-layer=slope] .bpb-layers-disclosure').click();
            // Status and Retry sit beside the angle list, not in a gap of their own.
            const slopeSettings = page.getByRole('region', { name: 'Slope angle settings' });
            await slopeSettings.getByRole('button', { name: 'Retry' }).waitFor();
            const fit = await slopeSettings.evaluate(detail => {
                const box = (selector: string) => detail.querySelector(selector)!.getBoundingClientRect();
                const list = box('.bpb-layers-legend'), text = box('.bpb-layers-feedback [role=status]'), action = box('.bpb-layers-retry');
                return { beside: text.left - list.right, separate: action.top - text.bottom, below: detail.getBoundingClientRect().bottom - Math.max(list.bottom, action.bottom),
                    extra: action.bottom - list.bottom, target: Math.min(action.width, action.height), width: action.width };
            });
            assert.ok(fit.beside > 0 && fit.separate >= -1 && fit.below <= 8 && fit.extra <= 1 && fit.target >= 44 && fit.width <= 72, 'compact slope feedback ' + JSON.stringify(fit));
            if (process.env.BPB_VERIFY_ARTIFACTS) await page.locator('.bpb-layers-panel').screenshot({ path: join(process.env.BPB_VERIFY_ARTIFACTS, `${context.engine}-slope-retry.png`) });
            const accuracy = page.getByRole('button', {name:'Accuracy', exact:true});
            await accuracy.press('Enter');
            const info = page.getByRole('dialog', {name:'Slope accuracy'});
            await info.waitFor();
            await page.keyboard.press('Escape');
            await info.waitFor({state:'hidden'});
            assert.ok(await accuracy.evaluate(node => node === document.activeElement));
            // Escape closes the panel and returns to its trigger rather than
            // acting on the map behind it.
            await slope.press('Escape');
            assert.equal(await page.locator('.bpb-layers-panel').isHidden(), true);
            assert.ok(await overlays.evaluate(node => node === document.activeElement));
            assert.equal(await page.locator('.bpb-layers-row[data-layer=slope] input').isChecked(), true);
            const search = page.getByRole('button', { name: 'Search places or coordinates' });
            const input = page.getByRole('combobox', { name: 'Search places or coordinates' });
            const go = async (coordinates: string) => {
                await search.click(); await input.fill(coordinates); await input.press('Enter');
                const dialog = page.getByRole('dialog', { name: 'Map location' });
                await dialog.waitFor();
                return dialog;
            };
            const outside = await go('51.5074, -0.1278');
            assert.match(await outside.locator('.point-coordinates').textContent() ?? '', /51\.5074/);
            await page.locator('canvas.maplibregl-canvas').click({ position: { x: 380, y: 340 } });
            await outside.waitFor({ state: 'hidden' });
            const back = await go('46.8517, -121.7603');
            await back.getByRole('button', { name: 'Close map location' }).click();
            await overlays.click();
            assert.equal(await slope.isDisabled(), false);
            assert.equal(await slope.isChecked(), false, 'returning to coverage requires an explicit layer re-enable');
        },
    }, {
        name: 'hardware terrain tilt keeps the canvas, summit, and open overlay settings',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            let demRequests = 0;
            const slopeTile = slopePng(steepTerrain());
            await page.route('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', route => route.fulfill({
                headers: { 'access-control-allow-origin': '*' }, body: slopeTile, contentType: 'image/png',
            }));
            await page.route('https://elevation.nationalmap.gov/**/identify?*', route => route.fulfill({
                headers: { 'access-control-allow-origin': '*' }, json: { value: 0 },
            }));
            const tiles = new Map<string, Buffer>();
            await page.route('https://tiles.mapterhorn.com/**', async route => {
                const tile = /\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(new URL(route.request().url()).pathname);
                if (!tile) return route.fulfill({status: 404, body: ''});
                demRequests++;
                if (!tiles.has(tile[0])) tiles.set(tile[0], syntheticDemWebp(+tile[1], +tile[2], +tile[3]));
                await route.fulfill({headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp', body: tiles.get(tile[0])}).catch(() => {});
            });
            let holdMarkers = false;
            const held: Array<{ id: string; respond: (value: LivePeakReply) => void }> = [];
            const cancellations = new Map<string, number>(), lookups: LivePeakViewport[] = [];
            await page.exposeBinding('bpbMarkerFixture', (_source, message: { type: string; id: string; view: LivePeakViewport }, _visible: boolean, elapsed: number) => {
                if (message.type === LIVE_PEAKS_CANCEL) {
                    cancellations.set(message.id, elapsed);
                    return { kind: 'cancelled' };
                }
                lookups.push(message.view);
                if (!holdMarkers) return { kind: 'ready', documents: ['<ts />'], viaTab: false };
                return new Promise<LivePeakReply>(respond => held.push({ id: message.id, respond }));
            });
            await context.open('/dist/map/peak-map.html');
            await page.evaluate(({ request, cancel }) => {
                let resetAt = -Infinity;
                document.addEventListener('click', event => {
                    if (event.target instanceof Element && event.target.closest('.map-compass')) resetAt = performance.now();
                }, true);
                const send = chrome.runtime.sendMessage.bind(chrome.runtime);
                chrome.runtime.sendMessage = ((message: { type?: string }) => message.type === request || message.type === cancel
                    ? window.bpbMarkerFixture(message, false, performance.now() - resetAt) : send(message)) as typeof send;
            }, { request: LIVE_PEAKS_REQUEST, cancel: LIVE_PEAKS_CANCEL });
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            assert.equal(demRequests, 0, 'the flat Esri map must not request DEM tiles');
            const canvas = page.locator('canvas.maplibregl-canvas');
            const renderer = await canvas.evaluate(element => {
                const gl = (element as HTMLCanvasElement).getContext('webgl2');
                const info = gl?.getExtension('WEBGL_debug_renderer_info');
                return info && String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL));
            });
            assert.ok(renderer && !/software|swiftshader|llvmpipe/i.test(renderer), 'expected hardware WebGL, got ' + renderer);
            await canvas.evaluate(element => { element.dataset.testOriginal = 'yes'; });
            await page.locator('button[data-peak-id="44486"]').click();
            await page.getByRole('heading', { name: 'Cowlitz Rocks' }).waitFor();
            assert.equal(await page.getByRole('link', { name: 'Wikidata', exact: true }).getAttribute('href'), 'https://www.wikidata.org/wiki/Q21159311');
            await page.getByRole('button', { name: 'Peaks in view', exact: true }).click();
            await page.locator('button[data-peak-id="2296"]').click();
            await page.getByRole('button', { name: 'Overlays' }).click();
            const slope = page.getByRole('checkbox', { name: 'Slope angle', exact: true });
            const slopeReady = page.waitForResponse('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**');
            await slope.check(); await slopeReady;
            await page.locator('[data-layer=slope] .bpb-layers-disclosure').click();
            const detail = page.getByRole('region', { name: 'Slope angle settings' });
            await detail.waitFor();
            const zoom = page.getByRole('button', { name: 'Zoom in' });
            const before = await zoom.boundingBox();
            const terrain = page.getByRole('button', { name: 'Show 3D terrain' });
            await terrain.click();
            const consent = page.getByRole('dialog', { name: 'Turn on 3D maps?' });
            await consent.waitFor();
            assert.equal(demRequests, 0, 'opening the consent dialog must not start DEM');
            await consent.getByRole('button', { name: 'Cancel' }).click();
            assert.equal(await terrain.evaluate(node => node === document.activeElement), true);
            await terrain.press('Enter');
            await consent.getByRole('button', { name: 'Enable and open 3D' }).click();
            await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
            await page.getByRole('button', { name: 'Reset north' }).waitFor();
            assert.ok(demRequests > 0);
            assert.equal(await canvas.getAttribute('data-test-original'), 'yes');
            assert.equal(await detail.isVisible(), true);
            assert.equal(await page.getByRole('heading', { name: 'Mount Rainier' }).count(), 1);
            const dot = page.locator('.map-peak-dot[data-peak-id="2296"]');
            await dot.and(page.locator('[data-selected=true]')).waitFor();
            const ring = await dot.boundingBox();
            const label = await page.locator('.map-mark--summit').boundingBox();
            assert.ok(ring && label && ring.y >= label.y + label.height && Math.abs(ring.x + ring.width / 2 - label.x - label.width / 2) < 2,
                'The selected peak ring must be visible directly below its label in pitched terrain.');
            assert.equal(await dot.evaluate(node => getComputedStyle(node).opacity), '1');
            await page.getByRole('button', { name: 'Peaks in view', exact: true }).click();
            const target = await dot.boundingBox();
            assert.ok(target);
            await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
            await page.getByRole('heading', { name: 'Mount Rainier' }).waitFor();
            await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2, { button: 'right' });
            const point = page.getByRole('dialog', { name: 'Map location' });
            await point.waitFor();
            await point.getByText('≈ 0.0°', { exact: true }).waitFor();
            await point.getByRole('button', { name: 'Close map location' }).click();
            holdMarkers = true;
            await canvas.press('Shift+ArrowRight');
            await page.waitForFunction(() => {
                const bearing = document.querySelector<SVGElement>('.map-compass-needle')?.style.transform;
                return !!bearing && bearing !== 'rotate(0deg)';
            });
            const turned = await waitForCondition(() => held.find(entry => !cancellations.has(entry.id)), {
                description: 'held live request after the map turns',
            });
            assert.ok(lookups.length > 1 && lookups.every(item => livePeakBoxes(item).length > 0),
                'every flat and tilted lookup stays within the size Peakbagger answers: ' + JSON.stringify(lookups));
            if (process.env.BPB_LIVE_PEAK_EVIDENCE) console.log(JSON.stringify({ lookups }));
            try {
                await page.getByRole('button', { name: 'Reset north' }).click();
                await waitForCondition(() => {
                    const elapsed = cancellations.get(turned.id);
                    return elapsed === undefined ? null : { elapsed };
                }, { description: 'cancellation of the viewport before the compass animation ends' }).then(({ elapsed }) => {
                    assert.ok(elapsed >= 0 && elapsed < 450, `camera reset should cancel at move start (${elapsed} ms)`);
                });
            } finally {
                holdMarkers = false;
                for (const request of held) request.respond({ kind: 'cancelled' });
            }
            await page.waitForFunction(() => document.querySelector<SVGElement>('.map-compass-needle')?.style.transform === 'rotate(0deg)');
            await canvas.press('Escape');
            await page.getByRole('button', { name: 'Show 3D terrain' }).waitFor();
            assert.equal(await canvas.getAttribute('data-test-original'), 'yes');
            assert.equal(await detail.isVisible(), true);
            assert.equal(await page.getByRole('button', { name: 'Reset north' }).count(), 0);
            assert.deepEqual(await zoom.boundingBox(), before);
            const stored = () => page.evaluate(async ({ name, key }) => ({
                cache: await window.caches.has(name),
                index: !!(await chrome.storage.local.get(key))[key],
            }), { name: terrainCache.CACHE_NAME, key: terrainCache.INDEX_KEY });
            await waitForCondition(stored, { description: 'terrain tiles and index persisted before the change',
                isReady: value => value.cache && value.index });
            await page.evaluate(async () => {
                const { bpbDeviceSettings } = await chrome.storage.local.get('bpbDeviceSettings');
                const current = bpbDeviceSettings as { settings?: Record<string, unknown> } | undefined;
                await chrome.storage.local.set({ bpbDeviceSettings: {
                    schemaVersion: 1, settings: { ...current?.settings, terrainCacheLimitMb: 0 },
                } });
            });
            await waitForCondition(stored, { description: 'zero budget clears terrain while the map is flat',
                isReady: value => !value.cache && !value.index });
            const beforeNoCache = demRequests;
            await terrain.click();
            await page.getByRole('button', { name: 'Switch to 2D' }).waitFor();
            assert.ok(demRequests > beforeNoCache, 'zero storage still allows requested terrain');
            assert.deepEqual(await stored(), { cache: false, index: false });
            await page.getByRole('button', { name: 'Switch to 2D' }).click();
            await terrain.waitFor();
            await page.getByRole('button', { name: 'Overlays' }).click();
            const picker = page.getByRole('combobox', { name: 'Base map' });
            const vector = Buffer.from(fromGeojsonVt({ grounds: { features: [{ type: 3,
                geometry: [[[0, 0], [4096, 0], [4096, 4096], [0, 4096], [0, 0]]], tags: {} }] } }, { version: 2, extent: 4096 }));
            await page.route('https://styles.maptoolkit.org/hiking.json', route => route.fulfill({
                headers: { 'access-control-allow-origin': '*' },
                json: { version: 8, sources: { fixture: { type: 'vector', tiles: ['https://tiles.maptoolkit.org/fixture/{z}/{x}/{y}.pbf'] } },
                    layers: [{ id: 'ground', type: 'fill', source: 'fixture', 'source-layer': 'grounds', paint: { 'fill-color': '#bad8ae' } }] },
            }));
            await page.route('https://tiles.maptoolkit.org/fixture/**', route => route.fulfill({
                headers: { 'access-control-allow-origin': '*' }, contentType: 'application/x-protobuf', body: vector,
            }));
            await picker.selectOption('BPB_MAPTOOLKIT');
            await page.getByRole('link', { name: '© Maptoolkit' }).waitFor();
            await picker.selectOption('L_AI');
            await page.locator('#bpb-map-viewport[data-basemap=L_AI]').waitFor();
            assert.equal(await canvas.getAttribute('data-test-original'), 'yes');
        },
    }, {
        name: 'a hidden tab keeps the point readout and resumes its unfinished reads',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            // Hold elevation tiles until released; each lookup then walks
            // the missing zoom levels without further holds.
            const tiles: { release: () => void }[] = [];
            let holding = true;
            await page.route('https://tiles.mapterhorn.com/**', async route => {
                if (holding) await new Promise<void>(release => tiles.push({ release }));
                else tiles.push({ release() {} });
                await route.fulfill({ status: 404, body: '' }).catch(() => {});
            });
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.locator('button[data-peak-id="2296"]').waitFor();
            try {
                await page.locator('canvas.maplibregl-canvas').click({ button: 'right', position: { x: 300, y: 300 } });
                const dialog = page.getByRole('dialog', { name: 'Map location' });
                await dialog.waitFor();
                await waitForCondition(() => tiles.length, { description: 'held elevation tile request' });
                const requested = tiles.length;
                await dialog.getByText('Loading…').first().waitFor();
                await setTabHidden(page, true);
                await setTabHidden(page, false);
                assert.equal(await dialog.isVisible(), true, 'switching tabs keeps the readout open');
                await waitForCondition(() => tiles.length > requested, { description: 'resumed elevation request' });
                holding = false;
                for (const tile of tiles) tile.release();
                await dialog.getByText('Unavailable', { exact: true }).waitFor();
            } finally {
                holding = false;
                for (const tile of tiles) tile.release();
            }
        },
    }, {
        name: 'retry and zoom actions hand focus to the list only when they held it',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            let failCatalog = true;
            await page.route('https://www.peakbagger.com/dist/map/peak-catalog.json', async route => {
                if (failCatalog) await route.fulfill({ status: 503, body: '' });
                else await route.fulfill({ body: await context.built('map/peak-catalog.json'), contentType: 'application/json' });
            });
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            const retry = page.getByRole('button', { name: 'Retry peaks' });
            await retry.waitFor();
            failCatalog = false;
            await retry.press('Enter');
            await page.locator('button[data-peak-id="2296"]').waitFor();
            await waitForCondition(() => page.evaluate(() => document.activeElement?.id === 'peaks-in-view-heading'),
                { description: 'focus on the peaks heading after Retry peaks' });
            // A pointer user who clicked elsewhere keeps their place when the
            // action leaves because the map was zoomed by other means.
            await page.getByRole('button', { name: 'Zoom out' }).click();
            const zoomToPeaks = page.getByRole('button', { name: 'Zoom to peaks' });
            await zoomToPeaks.focus();
            await page.locator('.map-brand h1').click();
            // A scripted click zooms without moving focus, like a wheel or pinch.
            await page.evaluate(() => [...document.querySelectorAll('button')]
                .find(button => button.getAttribute('aria-label') === 'Zoom in')!.click());
            await page.locator('button[data-peak-id="2296"]').waitFor();
            assert.equal(await page.evaluate(() => document.activeElement === document.body), true,
                'focus stays where the pointer user left it');
        },
    }, {
        name: 'focus moved while the map starts is not taken back by the canvas',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            // Move focus right after Load map's own click handler, before the
            // map can finish starting, as a fast keyboard user would.
            await page.evaluate(() => document.addEventListener('click', event => {
                if (!(event.target instanceof HTMLElement) || event.target.textContent !== 'Load map') return;
                queueMicrotask(() => document.querySelector<HTMLElement>('button[aria-label="Search places or coordinates"]')!.focus());
            }, { capture: true, once: true }));
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            await page.locator('button[data-peak-id="2296"]').waitFor();
            assert.equal(await page.evaluate(() => document.activeElement?.matches('button[aria-label="Search places or coordinates"]')), true);
        },
    }, {
        name: 'narrow zoom to peaks keeps focus on the peak list button',
        viewport: { width: 390, height: 790 },
        stub: { settings: { theme: 'dark' } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.locator('.map-peak-dot[data-peak-id="2296"]').waitFor();
            await page.getByRole('button', { name: 'Zoom out' }).click();
            const zoomToPeaks = page.getByRole('button', { name: 'Zoom to peaks' });
            await zoomToPeaks.press('Enter');
            await page.locator('.map-peak-dot[data-peak-id="2296"]').waitFor();
            await waitForCondition(() => page.evaluate(() => document.activeElement?.classList.contains('rail-disclosure')),
                { description: 'focus on the Peaks in view button after Zoom to peaks' });
        },
    }, {
        name: 'a place beyond map coverage keeps its details and leaves the current start',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context, false, placeSearchEndpoint);
            await stubLocation(context, 'prompt');
            await page.route(placeSearchEndpoint, route => route.fulfill({
                headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
                json: { version: 1, dataset: '2026-11-29', truncated: false, results: [
                    { id: 77, name: 'Polar Fixture Lake', kind: 'lake', latitude: 87, longitude: 10, match: 0 }] },
            }));
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Use my location' }).click();
            await page.getByText('Finding your location…').waitFor();
            await page.getByRole('button', { name: 'Search places or coordinates' }).click();
            const field = page.getByRole('combobox', { name: 'Search places or coordinates' });
            await field.fill('Polar Fixture Lake');
            await page.getByRole('button', { name: 'Search online' }).click();
            await page.getByRole('option', { name: /^Polar Fixture Lake/ }).click();
            const place = page.getByRole('heading', { name: 'Polar Fixture Lake', exact: true });
            await place.waitFor();
            await page.getByText(/Outside map coverage/).waitFor();
            await page.evaluate(() => window.bpbLocation.resolve(0, 39.1, -106.4));
            await afterRender(page);
            assert.equal(await place.isVisible(), true, 'a late location fix does not replace the selected place');
            assert.equal(await page.locator('.map-start-card h2').textContent(), 'Mount Rainier');
        },
    }, {
        name: 'inspecting a place panned out of view recenters it and reads its overlays',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context, false, placeSearchEndpoint);
            await page.route('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', route => route.fulfill({status:503,body:''}));
            await page.route('https://elevation.nationalmap.gov/**', route => route.fulfill({
                status: 503, headers: { 'access-control-allow-origin': '*' }, body: '',
            }));
            await page.route(placeSearchEndpoint, route => route.fulfill({
                headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
                json: { version: 1, dataset: '2026-11-29', truncated: false, results: [
                    { id: 41, name: 'Lake Serene', locality: 'near Index, WA', kind: 'lake', latitude: 47.8, longitude: -121.55, match: 0 }] },
            }));
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            await page.getByRole('button', { name: 'Overlays' }).click();
            await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).check();
            await page.getByRole('button', { name: 'Overlays' }).click();
            await page.getByRole('button', { name: 'Search places or coordinates' }).click();
            await page.getByRole('combobox', { name: 'Search places or coordinates' }).fill('Lake Serene');
            await page.getByRole('button', { name: 'Search online' }).click();
            await page.getByRole('option', { name: /^Lake Serene/ }).click();
            await page.getByRole('heading', { name: 'Lake Serene', exact: true }).waitFor();
            const ring = page.locator('.map-mark--place[data-place-key=geo-41]');
            await ring.waitFor();
            await page.mouse.move(150, 400); await page.mouse.down();
            await page.mouse.move(850, 400, { steps: 8 }); await page.mouse.up();
            await waitForCondition(async () => {
                const box = await ring.boundingBox();
                return !box || box.x > 900;
            }, { description: 'the place out of the map view' });
            await page.getByRole('button', { name: 'Inspect point' }).last().click();
            const dialog = page.getByRole('dialog', { name: 'Map location' });
            await dialog.waitFor();
            await dialog.getByText('USGS slope').waitFor();
            const box = (await ring.boundingBox())!;
            assert.ok(box.x > 0 && box.x < 900, 'the place is back in view');
        },
    }, {
        name: 'the last painted basemap wins while a previous save is still queued',
        viewport: { width: 1280, height: 800 },
        stub: { settings: { rememberMapLayer: true, mapLastLayer: 'L_AG' } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            const topo = page.locator('#bpb-map-viewport[data-basemap=L_AG]');
            await topo.waitFor();
            // Hold the worker queue so both choices see the same storage snapshot.
            const saves = await page.evaluateHandle(() => {
                const send = chrome.runtime.sendMessage.bind(chrome.runtime);
                let release = () => {};
                let queue: Promise<unknown> = new Promise<void>(resolve => { release = resolve; });
                const choices: string[] = [];
                chrome.runtime.sendMessage = ((message: { type?: string; patch?: { mapLastLayer?: string } }) => {
                    if (message.type !== 'SETTINGS_PATCH' || !message.patch?.mapLastLayer) return send(message);
                    choices.push(message.patch.mapLastLayer);
                    queue = queue.then(() => send(message));
                    return queue;
                }) as typeof chrome.runtime.sendMessage;
                return async () => { release(); await queue; return choices; };
            });
            const picker = page.getByRole('combobox', { name: 'Base map' });
            await picker.press('e');
            await page.locator('#bpb-map-viewport[data-basemap=L_AI]').waitFor();
            await picker.press('e');
            await topo.waitFor();
            const choices = await saves.evaluate(finish => finish());
            assert.equal(await rememberedBasemap(page), 'L_AG', 'the saved default should match the last successful pick');
            assert.deepEqual(choices, ['L_AI', 'L_AG']);
        },
    }, {
        name: 'a back-forward cache round trip resumes the map without overwriting a newer basemap preference',
        viewport: { width: 1280, height: 800 },
        stub: { settings: { rememberMapLayer: true, mapLastLayer: 'L_AG' } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            const topo = page.locator('#bpb-map-viewport[data-basemap=L_AG]');
            await topo.waitFor();
            const rainier = page.locator('button[data-peak-id="2296"]');
            await rainier.waitFor();
            const canvas = page.locator('canvas.maplibregl-canvas');
            await canvas.click({ button: 'right', position: { x: 300, y: 300 } });
            const dialog = page.getByRole('dialog', { name: 'Map location' });
            await dialog.waitFor();
            const transition = (type: string) => page.evaluate(name => {
                const event = new Event(name) as Event & { persisted: boolean };
                Object.defineProperty(event, 'persisted', { value: true });
                window.dispatchEvent(event);
            }, type);
            // A newer choice in another tab becomes the default for new maps.
            await page.evaluate(() => chrome.storage.sync.set({ bpbSettings: { rememberMapLayer: true, mapLastLayer: 'L_AI' } }));
            await afterRender(page);
            // The returning page reloads its own tiles and closes the old readout.
            await transition('pagehide');
            const resumedTiles = page.waitForRequest('https://services.arcgisonline.com/**/World_Topo_Map/**');
            await transition('pageshow');
            await resumedTiles;
            await topo.waitFor();
            await afterRender(page);
            assert.equal(await rememberedBasemap(page), 'L_AI', 'a renderer reload leaves the newer preference in storage');
            await dialog.waitFor({ state: 'detached' });
            await rainier.waitFor();
            assert.equal(await canvas.count(), 1, 'the original map resumes rather than rebuilding');
            await page.getByRole('button', { name: 'Zoom in' }).click();
            await page.getByText(/mapped peaks?$/).first().waitFor();
            await canvas.click({ button: 'right', position: { x: 320, y: 320 } });
            await dialog.waitFor();
        },
    }, {
        name: 'peak dots take 24 px mouse and 44 px touch targets',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            const dot = page.locator('.map-peak-dot[data-peak-id="2296"]');
            await dot.waitFor();
            await page.locator('button[data-peak-id="2296"]').waitFor();
            // Tap beside Rainier on the side farthest from any other dot.
            const { x, y, angle, clearance } = await dot.evaluate(node => {
                const center = (element: Element) => {
                    const rect = element.getBoundingClientRect();
                    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                };
                const self = center(node);
                const others = [...document.querySelectorAll('.map-peak-dot')].filter(other => other !== node).map(center);
                let best = { angle: 0, clearance: 0 };
                for (let step = 0; step < 16; step++) {
                    const turn = step * Math.PI / 8;
                    const spot = { x: self.x + 18 * Math.cos(turn), y: self.y + 18 * Math.sin(turn) };
                    const free = Math.min(...others.map(other => Math.hypot(other.x - spot.x, other.y - spot.y)));
                    if (free > best.clearance) best = { angle: turn, clearance: free };
                }
                return { ...self, ...best };
            });
            assert.ok(clearance > 22, 'the fixture needs a free side beside Rainier');
            const tap = { x: Math.round(x + 18 * Math.cos(angle)), y: Math.round(y + 18 * Math.sin(angle)) };
            const heading = page.getByRole('heading', { name: 'Mount Rainier', exact: true });
            await page.evaluate(() => {
                const watch = window as Window & { bpbRainierOpened?: boolean };
                watch.bpbRainierOpened = false;
                new MutationObserver(() => {
                    if ([...document.querySelectorAll('.summit-name')].some(node => node.textContent === 'Mount Rainier')) watch.bpbRainierOpened = true;
                }).observe(document.body, { childList: true, subtree: true, characterData: true });
            });
            await page.mouse.click(tap.x, tap.y);
            // A later click on another dot proves the first one was handled.
            const other = page.locator('.map-peak-dot:not([data-peak-id="2296"])').first();
            const otherId = await other.getAttribute('data-peak-id');
            const otherBox = (await other.boundingBox())!;
            await page.mouse.click(otherBox.x + otherBox.width / 2, otherBox.y + otherBox.height / 2);
            await page.locator('.summit-name').waitFor();
            assert.notEqual(otherId, '2296');
            assert.equal(await page.evaluate(() => (window as Window & { bpbRainierOpened?: boolean }).bpbRainierOpened), false,
                'a mouse click 18 px away is outside the 24 px target');
            if (context.engine !== 'chrome') return;
            const cdp = await page.context().newCDPSession(page);
            try {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [tap] });
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            } finally { await cdp.detach(); }
            await heading.waitFor();
        },
    }, {
        name: 'the summit name tag links to Peakbagger without taking map gestures',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            const href = 'https://www.peakbagger.com/peak.aspx?pid=2296';
            await page.context().route(href, route => route.fulfill({ contentType: 'text/html', body: '<title>Peak page</title>' }));
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.locator('button[data-peak-id="2296"]').click();
            const tag = page.locator('.map-mark--summit');
            const link = tag.getByRole('link', { name: 'Mount Rainier', exact: true });
            await link.waitFor();
            assert.equal(await link.getAttribute('href'), href);
            assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
            const box = async () => (await tag.boundingBox())!;
            // Pans ease out, so measure only once the tag stops.
            const settled = async () => {
                let last = '';
                await waitForCondition(async () => {
                    const next = JSON.stringify(await box()), still = next === last;
                    last = next;
                    return still;
                }, { description: 'a still name tag', intervalMs: 100 });
                return box();
            };
            const dot = page.locator('.map-peak-dot[data-peak-id="2296"]');
            const clear = async (what: string) => {
                const name = await box(), ring = (await dot.boundingBox())!;
                assert.ok(name.y + name.height <= ring.y, what + ' covers its dot: ' + JSON.stringify({ name, ring }));
            };
            await clear('the name tag');
            const opened: string[] = [];
            page.context().on('page', popup => { opened.push(popup.url()); });
            // Click the padding: the whole tag is the target, not just its text.
            const at = await settled();
            const [popup] = await Promise.all([page.waitForEvent('popup'), page.mouse.click(at.x + 4, at.y + 4)]);
            await popup.waitForURL(href);
            await popup.close();
            // Shift+click must reach the link instead of starting a box zoom.
            const [shifted] = await Promise.all([page.context().waitForEvent('page'),
                page.locator('.map-mark--summit a').click({ modifiers: ['Shift'] })]);
            await shifted.close();
            // A right click keeps the browser's own link menu.
            const menu = (selector: string) => page.locator(selector).evaluate(node => new Promise<boolean>(resolve => {
                const { left, top, width, height } = node.getBoundingClientRect();
                const init = { bubbles: true, cancelable: true, button: 2, clientX: left + width / 2, clientY: top + height / 2 };
                node.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 2 }));
                const event = new MouseEvent('contextmenu', init);
                node.dispatchEvent(event);
                node.dispatchEvent(new MouseEvent('mouseup', init));
                resolve(event.defaultPrevented);
            }));
            assert.equal(await menu('.map-mark--summit a'), false, 'the link menu was cancelled');
            // A drag that starts on the tag pans the map and opens nothing.
            await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
            await page.mouse.down();
            await page.mouse.move(at.x + at.width / 2 + 60, at.y + at.height / 2 + 40, { steps: 6 });
            await page.mouse.up();
            await waitForCondition(async () => (await box()).x > at.x + 30, { description: 'the name tag following a pan' });
            const moved = await settled();
            assert.equal(opened.length, 2, 'panning from the tag opened a page');
            // Inspect point reads the map under the tag instead of leaving it.
            await page.getByRole('button', { name: 'Inspect point', exact: true }).click();
            await page.mouse.click(moved.x + moved.width / 2, moved.y + moved.height / 2);
            const point = page.getByRole('dialog', { name: 'Map location' });
            await point.waitFor();
            await point.getByRole('button', { name: 'Close map location' }).click();
            assert.equal(opened.length, 2, 'inspecting through the tag opened a page');
            // The keyboard still follows the link in Inspect point, and only the link.
            await page.getByRole('button', { name: 'Inspect point', exact: true }).click();
            await link.focus();
            const [inspected] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
            await inspected.close();
            assert.equal(await point.count(), 0, 'the tag click also reached the map');
            await page.getByRole('button', { name: 'Inspect point', exact: true }).click();
            // Repainting the markers keeps keyboard focus on the link.
            await link.focus();
            await tag.evaluate(node => {
                new MutationObserver(() => { node.dataset.testRepainted = 'yes'; }).observe(node, { childList: true, subtree: true });
            });
            // A menu event while the map moves ends a right-drag; it must stay cancelled.
            assert.equal(await link.evaluate(node => {
                node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true }));
                const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
                node.dispatchEvent(event);
                return event.defaultPrevented;
            }), true, 'a moving map opened the link menu');
            await waitForCondition(async () => (await box()).x < moved.x - 30, { description: 'the name tag following a keyboard pan' });
            await tag.and(page.locator('[data-test-repainted]')).waitFor();
            assert.ok(await link.evaluate(node => node === document.activeElement));
            const [keyed] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
            await keyed.waitForURL(href);
            await keyed.close();
            // A wrapped name grows away from its dot.
            await link.evaluate(node => { node.textContent = 'A long summit name that wraps over several lines of its tag'; });
            assert.ok((await box()).height > at.height + 10, 'the fixture name must wrap');
            await clear('a wrapped name');
            // Out of view, the tag leaves the Tab order; back in view, it returns.
            const face = page.locator('.map-mark--summit a');
            const canvas = page.locator('canvas.maplibregl-canvas');
            await canvas.focus();
            for (let press = 0; press < 12 && await face.getAttribute('tabindex') !== '-1'; press++) {
                await page.keyboard.press('ArrowRight'); await settled();
            }
            assert.equal(await face.getAttribute('tabindex'), '-1', 'an off-screen tag still takes Tab focus');
            for (let press = 0; press < 12 && await face.getAttribute('tabindex') !== '0'; press++) {
                await page.keyboard.press('ArrowLeft'); await settled();
            }
            assert.equal(await face.getAttribute('tabindex'), '0');
        },
    }, {
        name: 'a place without a Peakbagger page keeps a plain name tag',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Search places or coordinates' }).click();
            await page.getByRole('combobox', { name: 'Search places or coordinates' }).fill('Emmons Glacier');
            await page.getByRole('option', { name: /^Emmons Glacier Glacier/ }).first().click();
            await page.getByRole('button', { name: 'Load map' }).click();
            const tag = page.locator('.map-mark--summit');
            await tag.waitFor();
            assert.equal(await tag.locator('a').count(), 0);
            assert.equal(await tag.getAttribute('aria-hidden'), 'true');
        },
    }, {
        name: 'failed basemap keeps last visible imagery and a stable retry action',
        viewport: { width: 390, height: 790 },
        stub: { settings: { theme: 'dark', rememberMapLayer: true, mapLastLayer: 'L_AG' } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            let succeed = false;
            let release = () => {};
            const held = new Promise<void>(resolve => { release = resolve; });
            const satellite = 'https://services.arcgisonline.com/**/World_Imagery/**';
            const tile = await readFile(new URL('../../../scripts/showcase/terrain-basemap-tile.png', import.meta.url));
            await page.route(satellite, async route => {
                if (!succeed) return route.fulfill({ status: 503, body: '', headers: { 'access-control-allow-origin': '*' } });
                await held;
                await route.fulfill({ body: tile, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
            });
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            const previous = page.locator('#bpb-map-viewport[data-basemap=L_AG]');
            await previous.waitFor();
            const picker = page.getByRole('combobox', { name: 'Base map' });
            await picker.press('e');
            await page.getByText('Esri Satellite unavailable.').waitFor({ timeout: 18000 });
            assert.equal(await previous.count(), 1);
            assert.equal(await rememberedBasemap(page), 'L_AG', 'a failed choice does not become the default');
            const retry = page.getByRole('button', { name: 'Retry map' });
            const checkTarget = async (state: string) => {
                await afterRender(page);
                const directory = process.env.BPB_VERIFY_ARTIFACTS;
                if (directory) await page.screenshot({ path: join(directory, `${context.engine}-basemap-${state}.png`) });
                const hit = await retry.evaluate(button => {
                    const rect = button.getBoundingClientRect();
                    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
                    return button.contains(target) ? 'Retry map' : target?.className;
                });
                assert.equal(hit, 'Retry map', state + ' must leave the retry target unobstructed');
                const space = await page.locator('.map-base-recovery').evaluate(notice =>
                    notice.getBoundingClientRect().top - document.querySelector('.map-top-controls')!.getBoundingClientRect().bottom);
                assert.ok(space >= 0, state + ' must leave the whole notice below the picker, gap ' + space);
            };
            const layout = () => page.evaluate(() => [
                scrollY, document.querySelector('.map-workspace')!.scrollTop,
                ...['.map-header', '.map-viewport', '.map-basemap', '.map-navigation', '.peak-rail'].map(selector =>
                    document.querySelector(selector)!.getBoundingClientRect().toJSON()),
            ]);
            await checkTarget('narrow');
            await page.setViewportSize({ width: 390, height: 420 });
            await page.getByRole('button', { name: 'Search places or coordinates' }).click();
            await checkTarget('search');
            await page.getByRole('button', { name: 'Done with search' }).click();
            await page.setViewportSize({ width: 390, height: 230 });
            await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
            await checkTarget('enlarged');
            await page.evaluate(() => { document.documentElement.style.removeProperty('font-size'); });
            await checkTarget('short');
            const before = await retry.boundingBox(), surrounding = await layout();
            succeed = true;
            try {
                await retry.click();
                await page.getByText('Loading base map…').waitFor();
                await checkTarget('pending');
                assert.equal(await retry.getAttribute('aria-disabled'), 'true');
                assert.equal(await retry.evaluate(node => node === document.activeElement), true);
                assert.deepEqual(await retry.boundingBox(), before);
                assert.deepEqual(await layout(), surrounding);
                assert.equal(await previous.count(), 1);
                await retry.press('Enter');
                assert.equal(await retry.getAttribute('aria-disabled'), 'true');
                release();
                await page.locator('#bpb-map-viewport[data-basemap=L_AI]').waitFor();
                await waitForCondition(() => rememberedBasemap(page), {
                    description: 'the retried picker choice becomes the default', isReady: value => value === 'L_AI',
                });
                assert.equal(await retry.count(), 0);
                assert.equal(await picker.evaluate(node => node === document.activeElement), true);
                assert.deepEqual(await layout(), surrounding);
                assert.equal(await page.locator('canvas.maplibregl-canvas').count(), 1);
            } finally { release(); }
        },
    }, {
        name: 'context loss dismisses inspection and rebuilding preserves summit and base selection',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            await page.locator('button[data-peak-id="2296"]').click();
            await page.locator('.map-mark--summit').filter({ hasText: 'Mount Rainier' }).waitFor();
            const base = page.getByRole('combobox', { name: 'Base map' });
            await base.selectOption('L_AI');
            await page.locator('#bpb-map-viewport[data-basemap=L_AI]').waitFor();
            const canvas = page.locator('canvas.maplibregl-canvas');
            await canvas.click({ button: 'right', position: { x: 420, y: 150 } });
            await page.getByRole('dialog', { name: 'Map location' }).waitFor();
            await loseGraphics(canvas);
            await page.getByText(/lost its WebGL connection/).waitFor();
            const retry = page.getByRole('button', { name: 'Retry map' });
            assert.equal(await page.getByRole('dialog', { name: 'Map location' }).count(), 0);
            assert.equal(await retry.evaluate(node => node === document.activeElement), true);
            assert.equal(await canvas.count(), 0);
            await retry.press('Enter');
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            assert.equal(await canvas.count(), 1);
            assert.equal(await base.inputValue(), 'L_AI');
            await page.getByRole('heading', { name: 'Mount Rainier' }).waitFor();
            await page.locator('.map-mark--summit').filter({ hasText: 'Mount Rainier' }).waitFor();
            await canvas.click({ button: 'right', position: { x: 420, y: 150 } });
            await page.getByRole('dialog', { name: 'Map location' }).waitFor();
        },
    }, ...['desktop', 'narrow'].map((size): DomCase => ({
        name: 'BC land access keeps a touch target through denial and retires it after loading in ' + size + ' layout',
        viewport: size === 'desktop' ? { width: 1280, height: 875 } : { width: 390, height: 790 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await stubLocation(context, 'prompt');
            const image = (await readFile(new URL('../../../scripts/showcase/terrain-basemap-tile.png', import.meta.url))).toString('base64');
            let granted = false, release = () => {};
            const tiles = new Promise<void>(resolve => { release = resolve; });
            // MapLibre answers a failed tile by asking for its parents, whose
            // wider extents reach the US land service.
            await page.route('https://edits.nationalmap.gov/**', route => route.fulfill({
                headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: Buffer.from(image, 'base64'),
            }).catch(() => {}));
            const prompts: Array<(answer: boolean) => void> = [];
            await page.exposeBinding('bpbLandFixture', async (_source, action: string) => {
                if (action === 'permission') {
                    granted = await new Promise<boolean>(resolve => prompts.push(resolve));
                    return granted;
                }
                if (!granted) return { ok: false, code: 'bc-permission-required' };
                await tiles;
                return { ok: true, image };
            });
            await context.open('/dist/map/peak-map.html');
            if (size === 'narrow') await page.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
            await page.evaluate(() => {
                const api = chrome.runtime, send = api.sendMessage.bind(api);
                api.sendMessage = ((message: { type?: string }) => message.type === 'BC_LAND_TILE_GET'
                    ? window.bpbLandFixture('tile') : send(message)) as typeof api.sendMessage;
                Object.assign(chrome.permissions, { request: () => window.bpbLandFixture('permission') });
            });
            await page.getByRole('button', { name: 'Use my location' }).click();
            await page.evaluate(() => window.bpbLocation.resolve(0, 49.38, -123.1));
            await page.getByText('Starting near your location').waitFor();
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.locator('[data-basemap=L_AG]').waitFor();
            // The initial peak results share height with the map on narrow screens.
            await page.getByRole('button', { name: 'Refresh live peaks' }).waitFor();
            await page.getByRole('button', { name: 'Overlays' }).click();
            await page.getByRole('checkbox', { name: 'Public lands', exact: true }).check();
            await page.locator('[data-layer=land] .bpb-layers-disclosure').click();
            const allow = page.getByRole('button', { name: 'Allow BC land maps' });
            await allow.waitFor();
            const row = page.locator('.bpb-layers-row[data-layer=land]');
            const opacity = page.getByRole('slider', { name: 'Public lands opacity' });
            const recovery = page.locator('.bpb-layers-retry');
            const geometry = () => page.evaluate(() => [
                scrollY, document.querySelector('.bpb-layers-scroller')!.scrollTop,
                ...['.bpb-layers-panel', '.bpb-layers-feedback', '.bpb-layers-opacity'].map(selector =>
                    document.querySelector(selector)!.getBoundingClientRect().toJSON()),
            ]);
            const shot = async (state: string) => {
                const directory = process.env.BPB_VERIFY_ARTIFACTS;
                if (directory) await page.locator('.bpb-layers-panel').screenshot({ path: join(directory, `${context.engine}-bc-${size}-${state}.png`) });
            };
            // Below every overlay's row, the slider starts past a small screen's fold,
            // and using it scrolls there once.
            await opacity.scrollIntoViewIfNeeded();
            const before = (await allow.boundingBox())!, panel = await geometry();
            assert.ok(before.width >= 44 && before.height >= 44, 'Allow target ' + JSON.stringify(before));
            try {
                for (const index of [0, 1]) {
                    // Allow is busy while the map asks for those parents.
                    await waitForCondition(async () => {
                        if (prompts.length === index) await allow.press('Enter');
                        return prompts.length === index + 1;
                    }, { description: 'BC permission prompt' });
                    await page.getByText('Waiting', { exact: true }).waitFor();
                    if (!index) {
                        // Each opacity change republishes the last tile status.
                        await opacity.press('ArrowRight');
                        await opacity.press('ArrowLeft');
                        await allow.focus();
                    }
                    assert.equal(await page.locator('.bpb-layers-feedback [role=status]').textContent(), 'Waiting for BC access…');
                    assert.equal(await allow.getAttribute('aria-disabled'), 'true');
                    assert.deepEqual(await allow.boundingBox(), before);
                    assert.deepEqual(await geometry(), panel);
                    await allow.press('Enter');
                    assert.equal(prompts.length, index + 1);
                    if (index && size === 'narrow') await opacity.press('Home');
                    prompts[index]!(index === 1);
                    if (!index) {
                        await page.getByText('BC access not granted.').waitFor();
                        await shot('denied');
                        // The replay must not put the tile's own request back over the answer.
                        await opacity.press('ArrowRight');
                        await opacity.press('ArrowLeft');
                        await allow.focus();
                        await page.getByText('BC access not granted.').waitFor();
                        assert.equal(await page.getByText('Allow BC parcel maps.').count(), 0);
                        assert.deepEqual(await allow.boundingBox(), before);
                        assert.ok(await allow.evaluate(button => button === document.activeElement));
                    }
                }
                if (size === 'narrow') {
                    await waitForCondition(() => granted, { description: 'permission accepted at zero opacity' });
                    await afterRender(page);
                    assert.equal(await row.locator('.bpb-layers-summary').innerText(), '0%', 'no load while invisible');
                    assert.equal(await recovery.isVisible(), false);
                    await opacity.press('End');
                }
                await page.getByText('Loading public lands', { exact: true }).waitFor();
                if (size === 'desktop') {
                    assert.deepEqual(await recovery.boundingBox(), before);
                    assert.equal(await recovery.getAttribute('aria-disabled'), 'true');
                }
                await shot('loading');
            } finally { release(); for (const answer of prompts) answer(false); }
            await row.getByText(size === 'narrow' ? '100%' : '25%', { exact: true }).waitFor();
            await shot('loaded');
            assert.equal(await recovery.isVisible(), false, 'successful coverage has no Retry action');
            const focus = size === 'narrow' ? opacity : row.locator('.bpb-layers-disclosure');
            assert.ok(await focus.evaluate(node => node === document.activeElement));
            assert.deepEqual(await geometry(), panel);
        },
    })), ...(['light', 'dark'] as const).map((theme): DomCase => ({
        name: 'the Strava heatmap asks for its one origin, explains a sign-in and loads each sport in ' + theme,
        viewport: theme === 'light' ? { width: 1280, height: 875 } : { width: 390, height: 844 },
        stub: { settings: { theme }, local: { bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { stravaHeatmap: true } } } } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            const image = (await readFile(new URL('../../../scripts/showcase/terrain-basemap-tile.png', import.meta.url))).toString('base64');
            const permissions: unknown[] = [], tiles: Record<string, unknown>[] = [];
            let answer = false, granted = false, signedIn = false;
            await page.exposeBinding('bpbStravaFixture', async (_source, action: string, detail: unknown) => {
                if (action === 'permission') { permissions.push(detail); return granted = answer; }
                tiles.push(detail as Record<string, unknown>);
                return !granted ? { ok: false, code: 'strava-permission-required' }
                    : signedIn ? { ok: true, image } : { ok: false, code: 'strava-sign-in-required' };
            });
            await context.open('/dist/map/peak-map.html');
            await page.evaluate(() => {
                const api = chrome.runtime, send = api.sendMessage.bind(api);
                api.sendMessage = ((message: { type?: string }) => message.type === 'STRAVA_TILE_GET'
                    ? window.bpbStravaFixture('tile', message) : send(message)) as typeof api.sendMessage;
                Object.assign(chrome.permissions, { request: (detail: unknown) => window.bpbStravaFixture('permission', detail) });
            });
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.locator('[data-basemap=L_AG]').waitFor();
            await page.getByRole('button', { name: 'Overlays' }).click();
            assert.equal(tiles.length, 0, 'the heatmap is off until chosen');
            await page.getByRole('checkbox', { name: 'Strava heatmap, experimental', exact: true }).check();
            await page.getByRole('button', { name: /^Adjust Strava heatmap/ }).click();
            const shot = async (state: string) => {
                const directory = process.env.BPB_VERIFY_ARTIFACTS;
                if (directory) await page.screenshot({ path: join(directory, `${context.engine}-strava-${theme}-${state}.png`) });
            };
            const allow = page.getByRole('button', { name: 'Allow Strava access' });
            await allow.waitFor();
            assert.equal(permissions.length, 0, 'choosing the overlay prompts for nothing');
            await allow.scrollIntoViewIfNeeded();
            await shot('permission');
            const before = (await allow.boundingBox())!;
            assert.ok(before.width >= 44 && before.height >= 44, 'Allow target ' + JSON.stringify(before));
            await allow.press('Enter');
            await page.getByText('Strava access not granted.').waitFor();
            assert.deepEqual(permissions, [{ origins: ['https://content-a.strava.com/*'] }]);
            assert.deepEqual(await allow.boundingBox(), before, 'a refusal keeps the action in place');
            answer = true;
            await allow.press('Enter');
            const guidance = page.getByText('Open Strava’s heatmap page, sign in if asked, then come back here.');
            await guidance.waitFor();
            const link = page.getByRole('link', { name: 'View on Strava', exact: true });
            assert.equal(await link.getAttribute('href'), 'https://www.strava.com/maps/global-heatmap');
            assert.equal(await allow.count(), 0, 'granted access is not asked for again');
            await shot('sign-in');
            const row = page.locator('.bpb-layers-row[data-layer=strava]');
            await row.getByText('Needs Strava', { exact: true }).waitFor();
            await page.evaluate(() => {
                const opened: unknown[][] = []; Object.assign(window, { bpbOpened: opened });
                window.open = (...args) => { opened.push(args); return null; };
            });
            const visit = page.getByRole('button', { name: 'Open Strava’s heatmap page. Opens in a new tab.' });
            const place = (await visit.boundingBox())!;
            assert.deepEqual([place.x, place.y, place.width], [before.x, before.y, before.width], 'the action stays where Allow was');
            // More tiles can still be on their way, and a busy action ignores the press.
            await waitForCondition(() => visit.getAttribute('aria-disabled'), { description: 'Open Strava is ready', isReady: value => value === 'false' });
            await visit.press('Enter');
            assert.deepEqual(await page.evaluate(() => (window as unknown as { bpbOpened: unknown[] }).bpbOpened),
                [['https://www.strava.com/maps/global-heatmap', '_blank', 'noopener,noreferrer']]);
            const leaveAndReturn = () => page.evaluate(() => {
                for (const hidden of [true, false]) {
                    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
                    document.dispatchEvent(new Event('visibilitychange'));
                }
            });
            // Coming back too soon asks again and keeps the way to Strava in place.
            const asked = tiles.length;
            await leaveAndReturn();
            await waitForCondition(async () => tiles.length > asked && await visit.getAttribute('aria-disabled') === 'false', { description: 'an early return is answered' });
            assert.deepEqual(await visit.boundingBox(), place); assert.ok(await visit.evaluate(node => node === document.activeElement));
            signedIn = true;
            await leaveAndReturn();
            await row.getByText('60%', { exact: true }).waitFor();
            await page.getByRole('link', { name: 'Strava Global Heatmap' }).first().waitFor();
            await shot('loaded');
            assert.ok(tiles.every(tile => !Object.hasOwn(tile, 'url')), 'the page never names an address');
            assert.equal(permissions.length, 2);
            assert.ok(tiles.every(tile => tile.sport === 'run'), 'only the picked sport is asked for');
            const sport = (name: string) => page.locator('.bpb-sports').getByRole('checkbox', { name, exact: true });
            const loaded = tiles.length, settled = () => page.locator('.bpb-layers-feedback').getByText('Dark lines are quiet trails, bright ones are busy.').waitFor();
            await settled();
            const winter = sport('Winter'); await winter.focus(); await afterRender(page);
            const at = (await winter.boundingBox())!;
            await winter.press('Space'); await waitForCondition(async () => tiles.length > loaded, { description: 'the new sport loads' }); await settled();
            assert.deepEqual([...new Set(tiles.slice(loaded).map(tile => tile.sport))], ['winter'], 'sports already on the map are not asked for again');
            assert.deepEqual(await winter.boundingBox(), at, 'loading does not move the list'); assert.ok(await winter.evaluate(node => node === document.activeElement));
            const arrow = page.getByRole('button', { name: 'Show foot sports', exact: true }), target = (await arrow.boundingBox())!;
            assert.ok(target.width >= 44 && target.height >= 44, 'arrow target ' + JSON.stringify(target));
            await arrow.press('Enter'); await sport('Hike').press('Space'); await sport('Trail run').press('Space'); await settled();
            assert.equal(await sport('Foot').evaluate(node => (node as HTMLInputElement).indeterminate), true);
            for (const name of ['Run', 'Walk', 'Cycling']) await sport(name).press('Space');
            await page.locator('.bpb-layers-feedback').getByText('Up to 6 at once. Untick one to add another.').waitFor();
            const water = sport('Water'); await water.press('Space');
            assert.equal(await water.isChecked(), false); assert.ok(await water.evaluate(node => node === document.activeElement), 'a full list keeps focus');
            assert.equal(await page.locator('.bpb-layers-panel').evaluate(node => node.scrollWidth > node.clientWidth), false, 'nothing is cut off sideways');
            await sport('Foot').scrollIntoViewIfNeeded(); await shot('sports');
            // The switch can be turned off in Settings while this map is open.
            await sport('Foot').focus();
            const total = tiles.length;
            await page.evaluate(() => chrome.storage.local.set({ bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: true, stravaHeatmap: false } } } }));
            await row.waitFor({ state: 'detached' });
            assert.ok(await page.locator('.bpb-layers-trigger').evaluate(node => node === document.activeElement), 'focus moves to the button that is left');
            assert.equal(await page.locator('.bpb-sports').count(), 0); assert.equal(await page.getByRole('link', { name: 'Strava Global Heatmap' }).count(), 0, 'its credit leaves with it');
            assert.equal(tiles.length, total);
            await page.evaluate(() => chrome.storage.local.set({ bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: true, stravaHeatmap: true } } } }));
            const cell = page.locator('.bpb-layers-row[data-layer=cell]'), cellSwitch = (on: boolean) => page.evaluate(value => chrome.storage.local.set({ bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: true, stravaHeatmap: true, cellCoverage: value } } } }), on);
            await cell.waitFor(); await cellSwitch(false); await cell.waitFor({ state: 'detached' }); await cellSwitch(true); await cell.waitFor();
            await row.waitFor(); assert.equal(await page.getByRole('checkbox', { name: 'Strava heatmap, experimental', exact: true }).isChecked(), false, 'it comes back off');
            // A page frozen for Back/Forward misses changes and learns them by reading.
            await page.evaluate(() => {
                const local = chrome.storage.local, get = local.get;
                dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
                local.get = (async () => ({ bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: true, stravaHeatmap: false } } } })) as unknown as typeof local.get;
                Object.assign(window, { restoreStorage: () => { local.get = get; } });
                dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
            });
            await row.waitFor({ state: 'detached' });
            await page.locator('.bpb-layers-row[data-layer=slope]').waitFor();
            // Back to the last value this page was told about, which is still news to it.
            await page.evaluate(() => {
                (window as unknown as { restoreStorage(): void }).restoreStorage();
                return chrome.storage.local.set({ bpbDeviceSettings: { schemaVersion: 1, settings: { experimentalFeatures: { peakMap: true, stravaHeatmap: true } } } });
            });
            await row.waitFor();
        },
    })), {
        name: 'graphics recovery retains public-land backoff after a partial load',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            let requested = 0, successful = 0, queries = 0;
            let release = () => {};
            const holdLimit = new Promise<void>(resolve => { release = resolve; });
            let releaseQuery = () => {};
            const holdQuery = new Promise<void>(resolve => { releaseQuery = resolve; });
            const tile = await readFile(new URL('../../../scripts/showcase/terrain-basemap-tile.png', import.meta.url));
            const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
            await page.route('https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/**', async route => {
                if (new URL(route.request().url()).pathname.endsWith('/0/query')) {
                    if (++queries === 1) await holdQuery;
                    return route.fulfill({ headers, json: { features: [] } }).catch(() => {});
                }
                if (++requested === 1) {
                    await holdLimit;
                    await route.fulfill({ status: 429, body: '', headers: { ...headers, 'retry-after': '600', 'access-control-expose-headers': 'Retry-After' } });
                } else {
                    await route.fulfill({ body: tile, contentType: 'image/png', headers });
                    successful++;
                }
            });
            try {
                await context.open('/dist/map/peak-map.html');
                await page.getByRole('button', { name: 'Load map' }).click();
                const overlays = page.getByRole('button', { name: 'Overlays' });
                await overlays.click();
                const layer = page.getByRole('checkbox', { name: 'Public lands', exact: true });
                await layer.check();
                await waitForCondition(() => successful > 0, { description: 'successful land tile before the provider rate limit' });
                await layer.press('Escape');
                const canvas = page.locator('canvas.maplibregl-canvas');
                const inspect = () => canvas.click({ button: 'right', position: { x: 420, y: 150 } });
                await inspect();
                const row = page.locator('.point-rows > div').filter({ hasText: 'Public lands' });
                const settled = row.locator('dd').filter({ hasText: /Service busy|No mapped parcel|Unavailable/ });
                await waitForCondition(() => queries === 1, { description: 'point query before the tile limit' });
                await row.getByText('Loading…').waitFor();
                release();
                const status = page.locator('.bpb-layers-row[data-layer="land"] .bpb-layers-summary');
                await status.filter({ hasText: 'Partly loaded' }).waitFor({ state: 'attached' });
                await setTabHidden(page, true);
                releaseQuery();
                await setTabHidden(page, false);
                await settled.waitFor();
                assert.equal(queries, 1, 'resuming an unfinished query respects a newer tile provider backoff');
                assert.equal(await row.locator('dd').textContent(), 'Service busy');
                await page.getByRole('button', { name: 'Close map location' }).click();
                await inspect();
                await settled.waitFor();
                assert.equal(queries, 1, 'inspecting a point cannot bypass the tile provider backoff');
                assert.equal(await row.locator('dd').textContent(), 'Service busy');
                const before = requested;
                await loseGraphics(canvas);
                await page.getByText(/lost its WebGL connection/).waitFor();
                await page.getByRole('button', { name: 'Retry map' }).press('Enter');
                await overlays.click();
                assert.equal(await layer.isChecked(), true);
                const recovered = await waitForCondition(async () => ({ requested, status: (await status.textContent())?.trim() }), {
                    description: 'the rebuilt overlay reports backoff or attempts a new request',
                    isReady: value => value.status === 'Service busy' || value.requested > before,
                });
                assert.equal(recovered.requested, before, 'rebuilding graphics cannot bypass the existing provider backoff');
                assert.equal(recovered.status, 'Service busy');
            } finally { release(); releaseQuery(); }
        },
    }, {
        name: 'OpenTopoMap paints with its credits and is remembered',
        viewport: { width: 1280, height: 800 },
        stub: { settings: { rememberMapLayer: true, mapLastLayer: 'L_AG' } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            const fetched: string[] = [];
            page.on('request', request => { if (/opentopomap/.test(request.url())) fetched.push(new URL(request.url()).host); });
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            const sources = page.locator('footer.map-attribution');
            assert.match(await sources.innerText(), /Powered by\s+Esri\s+· Sources: Esri, HERE, Garmin,[^]*the GIS User Community/,
                'Esri layers credit Esri and the service\'s own data providers');
            // The long topographic list stays on one line behind More, and the
            // toggle stays anchored while the list expands above it.
            const more = sources.getByRole('button', { name: 'More map sources' });
            const collapsed = (await sources.boundingBox())!, before = (await more.boundingBox())!;
            assert.ok(collapsed.height < 40, `the clipped source list keeps the footer to one line (${collapsed.height}px)`);
            await more.click();
            const less = sources.getByRole('button', { name: 'Less map sources' });
            assert.equal(await less.getAttribute('aria-expanded'), 'true');
            await waitForCondition(async () => (await sources.boundingBox())!.height,
                { description: 'expanded source list', isReady: height => height > collapsed.height + 4 });
            const after = (await less.boundingBox())!;
            assert.ok(Math.abs(after.x + after.width - before.x - before.width) <= 1 && Math.abs(after.y + after.height - before.y - before.height) <= 1,
                `the toggle stays anchored (${JSON.stringify(before)} → ${JSON.stringify(after)})`);
            await less.press('Enter');
            await more.waitFor();
            await waitForCondition(async () => (await sources.boundingBox())!.height,
                { description: 'collapsed source list', isReady: height => Math.abs(height - collapsed.height) <= 1 });
            const picker = page.getByRole('combobox', { name: 'Base map' });
            const saved = () => page.evaluate(() => ((globalThis as unknown as { __bpbDomTier: { messages: { type?: string; patch?: Record<string, unknown> }[] } })
                .__bpbDomTier.messages.filter(message => message.type === 'SETTINGS_PATCH' && 'mapLastLayer' in (message.patch ?? {}))
                .map(message => message.patch!.mapLastLayer)));
            await picker.press('o');
            await page.locator('#bpb-map-viewport[data-basemap=L_OT]').waitFor();
            await page.getByRole('link', { name: '© OpenTopoMap' }).waitFor();
            await page.getByRole('link', { name: '© OpenStreetMap contributors' }).waitFor();
            await waitForCondition(saved, { description: 'remembered OpenTopoMap', isReady: values => values.includes('L_OT') });
            assert.equal(await page.getByRole('link', { name: 'Esri', exact: true }).count(), 0, 'credits follow the active basemap');
            assert.equal(await sources.getByRole('button').count(), 0, 'a short credit has no source toggle');
            assert.deepEqual([...new Set(fetched)], ['a.tile.opentopomap.org']);
        },
    }, {
        name: 'a rate-limited raster provider cools its basemap down instead of offering an immediate retry',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            let limited = 0;
            await page.route('https://services.arcgisonline.com/**/World_Imagery/**', route => {
                limited++;
                return route.fulfill({ status: 429, body: '', headers: { 'access-control-allow-origin': '*',
                    'access-control-expose-headers': 'Retry-After', 'retry-after': '120' } });
            });
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            await page.getByRole('combobox', { name: 'Base map' }).selectOption('L_AI');
            await page.getByText('Map service is busy.', { exact: true }).waitFor({ timeout: 18000 });
            assert.ok(limited > 0);
            assert.equal(await page.getByRole('button', { name: 'Retry map' }).getAttribute('aria-disabled'), 'true',
                'Retry waits for the provider cooldown');
            assert.equal(await page.locator('#bpb-map-viewport[data-basemap=L_AG]').count(), 1, 'the previous basemap stays');
        },
    }, reselectUnavailableMap(true), reselectUnavailableMap(false), {
        // Load map reveals the side panel while MapLibre starts; the canvas
        // must not keep the full window width behind it.
        name: 'the map canvas matches its viewport once the side panel appears',
        viewport: { width: 1280, height: 800 },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            await waitForCondition(() => page.evaluate(() => ({
                map: Math.round(document.querySelector('.map-viewport')!.getBoundingClientRect().width),
                canvas: Math.round(document.querySelector('canvas.maplibregl-canvas')!.getBoundingClientRect().width),
            })), { description: 'canvas and viewport widths', timeoutMs: 5000, isReady: live => live.map === 1280 - 380 && live.canvas === live.map });
        },
    }, {
        name: 'the peaks panel resizes by drag and keyboard, keeps the map usable and remembers its width',
        viewport: { width: 1280, height: 800 },
        stub: { local: { bpbDeviceSettings: { schemaVersion: 1, settings: { peakMapPanelWidth: 500 } } } },
        async run(context) {
            const { page } = context;
            await prepare(context);
            await context.open('/dist/map/peak-map.html');
            await page.getByRole('button', { name: 'Load map' }).click();
            await page.getByRole('link', { name: 'Esri', exact: true }).waitFor();
            const splitter = page.getByRole('separator', { name: 'Resize peaks and planning' });
            const rail = page.locator('#map-peak-rail');
            const canvas = page.locator('canvas.maplibregl-canvas');
            const widths = () => page.evaluate(() => ({
                rail: Math.round(document.querySelector('#map-peak-rail')!.getBoundingClientRect().width),
                map: Math.round(document.querySelector('.map-viewport')!.getBoundingClientRect().width),
                canvas: Math.round(document.querySelector('canvas.maplibregl-canvas')!.getBoundingClientRect().width),
                now: Number(document.querySelector('[role=separator]')!.getAttribute('aria-valuenow')),
            }));
            // MapLibre follows the viewport, and the separator reports the panel it controls.
            const settle = (panel: number, label: string) => waitForCondition(widths, {
                description: label, timeoutMs: 5000, isReady: live => live.rail === panel && live.canvas === live.map && live.now === panel,
            });
            const saved = () => page.evaluate(() => ((globalThis as unknown as { __bpbDomTier: { messages: { type?: string; patch?: Record<string, unknown> }[] } })
                .__bpbDomTier.messages.filter(message => message.type === 'SETTINGS_PATCH' && 'peakMapPanelWidth' in (message.patch ?? {}))
                .map(message => message.patch!.peakMapPanelWidth)));
            // Key presses may save intermediate widths; only the last write and what was never written matter.
            const savedLast = (value: number | null) => waitForCondition(saved, {
                description: 'last saved width ' + value, timeoutMs: 5000, isReady: values => values.length > 0 && values.at(-1) === value,
            });
            await settle(500, 'the stored width');
            assert.equal(await splitter.getAttribute('aria-controls'), 'map-peak-rail');
            assert.equal(await splitter.getAttribute('aria-valuemax'), String(1280 - 320));
            assert.equal(await splitter.getAttribute('aria-valuemin'), '320');

            const drag = async (from: number, to: number) => {
                const box = (await splitter.boundingBox())!;
                const x = box.x + box.width / 2, y = box.y + box.height / 2;
                await page.mouse.move(x, y);
                await page.mouse.down();
                await page.mouse.move(x + (to - from) / 2, y, { steps: 3 });
                await page.mouse.move(x + to - from, y, { steps: 3 });
                return y;
            };
            await drag(0, -100);
            await page.mouse.up();
            await settle(600, 'after dragging 100 px left');
            await savedLast(600);
            assert.equal(await page.locator('.bpb-layout-menu:not([hidden])').count(), 0, 'a drag does not open the options menu');

            // Escape during a drag puts the panel back and saves nothing.
            await drag(0, 150);
            await settle(450, 'mid-drag');
            await page.keyboard.press('Escape');
            await page.mouse.up();
            await settle(600, 'after a cancelled drag');

            await splitter.press('ArrowRight');
            await settle(584, 'ArrowRight');
            await splitter.press('Shift+ArrowLeft');
            await settle(648, 'Shift+ArrowLeft');
            await splitter.press('Home');
            await settle(320, 'Home');
            // Presses faster than layout each count.
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.press('ArrowLeft');
            await settle(352, 'two quick presses');
            await splitter.press('End');
            await settle(960, 'End');
            // Browser shortcuts pass through: only the plain press below moves it.
            await splitter.press('Alt+ArrowLeft');
            await splitter.press('ArrowRight');
            await settle(944, 'Alt+ArrowLeft ignored');
            await splitter.press('End');
            await settle(960, 'End again');
            await savedLast(960);
            assert.equal((await saved()).includes(450), false, 'a cancelled drag is never saved');

            // A narrower window keeps at least 320 px of map without losing the choice.
            await page.setViewportSize({ width: 1000, height: 800 });
            await settle(680, 'a narrower window');
            assert.equal((await widths()).map, 320);
            await page.setViewportSize({ width: 1280, height: 800 });
            await settle(960, 'the window restored');

            // The map stays interactive beside a wide panel.
            await canvas.click({ button: 'right', position: { x: 160, y: 300 } });
            const location = page.getByRole('dialog', { name: 'Map location' });
            await location.waitFor();
            // Pressing the divider does not dismiss the open point readout.
            await drag(0, 40);
            await page.mouse.up();
            await settle(920, 'drag beside an open readout');
            assert.equal(await location.count(), 1);
            await page.keyboard.press('Escape');
            await location.waitFor({ state: 'detached' });

            // Keyboard and touch users reset from the options menu.
            await splitter.press('Enter');
            const automatic = page.getByRole('button', { name: 'Automatic width' });
            await automatic.press('Enter');
            await settle(380, 'menu reset');
            await savedLast(null);
            await splitter.press('End');
            await settle(960, 'End before double-click');
            await splitter.dblclick();
            await settle(380, 'double-click reset');
            await savedLast(null);

            // Crossing into the narrow layout mid-drag ends the drag and leaves the map clickable.
            await drag(0, -80);
            await page.setViewportSize({ width: 600, height: 800 });
            await splitter.waitFor({ state: 'detached' });
            await page.mouse.up();
            assert.equal(await page.locator('.map-resizing').count(), 0);
            await page.setViewportSize({ width: 1280, height: 800 });
            await settle(380, 'the cancelled drag after the breakpoint');
            await canvas.click({ button: 'right', position: { x: 160, y: 300 } });
            await location.waitFor();
            await page.keyboard.press('Escape');

            await page.getByRole('button', { name: 'Hide peaks and planning' }).click();
            await splitter.waitFor({ state: 'detached' });
            await rail.waitFor({ state: 'hidden' });
            await page.getByRole('button', { name: 'Show peaks and planning' }).click();
            await splitter.waitFor();
        },
    }])),
});

export default defineDomSuite({ name: 'standalone peak map', cases: [
    gateOff(false), gateOff(true), gateSwitchedOff, gateRestored(false), gateRestored(true), gateUnread,
    ...mapOn([
        ...atDefaultStart([pointForecast(true), webGlDenial, expiringLiveReply]),
        ...atDefaultStart([startCardFits(false), startCardFits(true)]),
        ...atDefaultStart([realLocation, locationTiming, locationBlocked, locationUnsupported, opensNearby, opening, openingWithoutSettings, openingHidden, locateOnMap]),
        zoneStartCase('America/Denver', 'Mount Elbert', 5736),
        zoneStartCase('Europe/Ljubljana', 'Triglav', 10160),
        zoneStartCase('Asia/Tokyo', 'Mount Fuji', 10882),
        // Firefox's automation refuses link names such as Asia/Katmandu as an
        // override, so pass the canonical zone. Chrome's Intl still reports ICU's
        // legacy Asia/Katmandu for it, which exercises the link table.
        zoneStartCase('Asia/Kathmandu', 'Mount Everest', 10640),
    ]),
] });
