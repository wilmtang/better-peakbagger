// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference lib="dom" />
import assert from 'node:assert/strict';

interface StatsDriver {
    evaluate<Result>(fn: (value: string) => Result, value: string): Promise<Awaited<Result>>;
    wait(condition: () => Promise<boolean>, description: string): Promise<unknown>;
    click(selector: string): Promise<unknown>;
    /** A real right-click at a point of the page. */
    context(x: number, y: number): Promise<unknown>;
    /** A real key press, delivered to whichever document has focus. */
    escape(): Promise<unknown>;
    /** Moves real focus into the open map's own document. */
    focusMap(surface: '3D' | '2D'): Promise<unknown>;
    screenshot(name: string): Promise<unknown>;
    /** Every tile or data request the page has made. */
    requests: readonly unknown[];
}
const PANEL = '.bpb-map-stats', BUTTON = '.bpb-map-location-stats';

/** The installed extension's Stats for nerds over an open native map with slope shading on, and then over its 3D frame. */
export async function verifyMapStats({ evaluate, wait, click, context, escape, focusMap, screenshot, requests }: StatsDriver) {
    const present = (selector: string) => evaluate(value => { const node = document.querySelector<HTMLElement>(value); return !!node && !node.hidden && getComputedStyle(node).visibility !== 'hidden'; }, selector);
    const text = (selector: string) => evaluate(value => document.querySelector(value)?.textContent ?? '', selector);
    const row = (id: string) => text(`${PANEL} [data-stat="${id}"] dd`);
    const state = () => evaluate(() => document.getElementById('bpb-terrain-toggle')!.textContent, '');
    const open = async (surface: string) => {
        const map = await evaluate(value => { const rect = document.querySelector(value === '3D' ? '#bpb-terrain-frame' : '#if')!.getBoundingClientRect(); return { x: rect.left + rect.width * .5, y: rect.top + rect.height * .5 }; }, surface);
        await context(map.x, map.y);
        await wait(() => present(BUTTON), `${surface} Map location opens`);
        const label = await text(BUTTON);
        assert.match(label, /^Stats for nerdsZoom \d+\.\d\d$/, `${surface} zoom is on the button before Stats opens`);
        return Number(/\d+\.\d\d$/.exec(label)![0]);
    };
    const settledRequests = async () => {
        let count = -1;
        await wait(async () => { const next = requests.length, same = next === count; count = next; if (!same) await new Promise(resolve => setTimeout(resolve, 400)); return same; }, 'map requests settle');
        return count;
    };
    const results: Record<string, unknown>[] = [];
    for (const surface of ['2D', '3D'] as const) {
        if (surface === '3D') {
            await click('#bpb-terrain-toggle');
            await wait(async () => await state() === '2D' && await evaluate(() => { const frame = document.getElementById('bpb-terrain-frame'); return !!frame && getComputedStyle(frame).opacity === '1'; }, ''), '3D opens again');
            await settledRequests();
        }
        const zoom = await open(surface), before = await settledRequests();
        await screenshot(`stats-menu-${surface}`);
        await click(BUTTON);
        await wait(() => present(PANEL), `${surface} Stats opens`);
        await wait(async () => (await row('size')) !== '—' && (surface === '2D' || await row('camera') !== '—'), `${surface} first reading`);
        assert.equal(await present('#bpb-peak-weather-menu'), false, `${surface} Stats replaces Map location`);
        // 3D opens on the native view, so both report Leaflet's own zoom.
        const native = await evaluate(() => (document.querySelector<HTMLIFrameElement>('#if')!.contentWindow as Window & { mapsPlaceholder: { getZoom(): number } }).mapsPlaceholder.getZoom(), '');
        const shown = Number(await text(`${PANEL} strong`));
        assert.ok(Math.abs(shown - native) < .006 && Math.abs(shown - zoom) < .006, `${surface} shows ${shown} for ${native}`);
        if (surface === '3D') assert.ok(Math.abs(Number(await row('camera')) + 1 - shown) < .006, 'raw camera zoom is one lower');
        assert.match(await row('status'), /^Active · \d+%$/); assert.equal(await row('source'), 'AWS Terrain Tiles');
        assert.equal(await row('renderer'), surface === '3D' ? 'MapLibre · 3D' : 'Leaflet');
        assert.equal(await settledRequests(), before, `${surface} Stats adds no requests`);
        // No covered control, and the whole panel on the map.
        const overlap = await evaluate(value => {
            const panel = document.querySelector('.bpb-map-stats')!.getBoundingClientRect(), map = document.querySelector(value === '3D' ? '#bpb-terrain-frame' : '#if')!.getBoundingClientRect();
            const hits = [...document.querySelectorAll('.bpb-layers-trigger, .bpb-layers-panel:not([hidden]), #bpb-terrain-toggle, .bpb-map-compass')].filter(node => {
                const box = node.getBoundingClientRect(); return box.width > 0 && box.left < panel.right && box.right > panel.left && box.top < panel.bottom && box.bottom > panel.top;
            }).map(node => node.id || node.className);
            return { hits, inside: panel.left >= map.left && panel.right <= map.right && panel.top >= map.top && panel.bottom <= map.bottom };
        }, surface);
        assert.deepEqual(overlap, { hits: [], inside: true }, `${surface} placement`);
        await screenshot(`stats-${surface}`);
        await focusMap(surface); await escape();
        await wait(async () => !await present(PANEL), `${surface} Escape closes Stats`);
        if (surface === '3D') {
            assert.equal(await state(), '2D', 'the same press leaves 3D open');
            await escape();
            await wait(async () => await state() === '3D', 'the next press leaves 3D');
        }
        results.push({ surface, zoom, native });
    }
    return results;
}
