// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayTiles, type OverlayActivityState } from '../../src/maps/map-overlay-tiles.ts';
import { needsStravaPage, rasterTileStatus } from '../../src/maps/map-overlay-providers.ts';
import { readLayerStatus } from '../../src/maps/map-layer-protocol.ts';
import { colorStravaTile, STRAVA_LEGEND_ENTRIES } from '../../src/maps/strava-heatmap.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { required } from '../helpers/required.mts';

const color = (red: number, alpha = 255) => { const pixel = Uint8ClampedArray.of(red, red, red, alpha); colorStravaTile(pixel); return [...pixel]; };
const tile = { z: 12, x: 663, y: 1442 };

// Records what each canvas draws and at what size.
function harness(t: TestContext, fetchStravaTile?: Parameters<typeof createOverlayTiles>[0]['fetchStravaTile']) {
    const states: OverlayActivityState[] = [], drawn: [number, number][] = [], colored: number[][] = [], direct: unknown[] = [];
    const previous = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async () => ({ width: 512, height: 512, close() {} }) as ImageBitmap;
    t.after(() => { if (previous === undefined) Reflect.deleteProperty(globalThis, 'createImageBitmap'); else globalThis.createImageBitmap = previous; });
    const document = { createElement: () => ({ width: 0, height: 0, getContext() {
        const canvas = this as { width: number; height: number };
        return { clearRect() {}, drawImage() { drawn.push([canvas.width, canvas.height]); },
            getImageData: () => ({ data: Uint8ClampedArray.of(0, 0, 0, 255, 200, 200, 200, 255) }),
            putImageData: (image: { data: Uint8ClampedArray }) => { colored.push([...image.data]); } };
    } }) } as unknown as Document;
    const tiles = createOverlayTiles({ document, fetchStravaTile, retryDelayMs: 0, onActivity: (_id, state) => states.push(state),
        fetchImpl: async url => { direct.push(url); throw new Error('Strava must not use the page’s own fetch'); } });
    t.after(() => tiles.dispose());
    return { tiles, states, drawn, colored, direct, draw: (at = tile) => tiles.draw('strava', at, tiles.canvas()),
        status: () => rasterTileStatus('strava', required(states.at(-1))) };
}
const fail = (code: string, extra = {}) => Object.assign(new Error(code), { code, ...extra });
const image = () => new Response(new Uint8Array(8), { headers: { 'content-type': 'image/png' } });

test('the heatmap starts off at 60% and survives settings saved before it existed', () => {
    assert.deepEqual(Schema.mapOverlayState().strava, { enabled: false, opacity: 60 });
    assert.equal((Schema.mapOverlayPreferences({ slope: 20 }) as Record<string, unknown>).strava, 60);
});

test('no activity stays clear, faint paths stay visible and the legend shows the drawn colors', () => {
    assert.equal(color(0)[3], 0); assert.equal(color(200, 0)[3], 0);
    assert.ok(color(1)[3] > 80, 'the faintest path is still visible');
    for (let heat = 2; heat < 256; heat++) assert.ok(color(heat)[3] >= color(heat - 1)[3], `intensity ${heat} never fades`);
    assert.equal(color(255)[3], 255);
    assert.deepEqual(STRAVA_LEGEND_ENTRIES.map(entry => entry.color), [24, 128, 240].map(heat => `rgb(${color(heat).slice(0, 3).join(',')})`));
});

test('tiles are colored at 512 pixels before they are scaled, and only through the worker', async t => {
    const env = harness(t, async () => image());
    await env.draw();
    assert.deepEqual(env.drawn, [[512, 512], [256, 256], [0, 0]].map(([w]) => [w || 256, w || 256]));
    assert.equal(env.colored[0][3], 0); assert.equal(env.colored[0][7], color(200)[3]);
    assert.equal(env.direct.length, 0); assert.equal(env.status().error, false);
    const bare = harness(t);
    await assert.rejects(bare.draw(), /extension worker/); assert.equal(bare.direct.length, 0);
});

test('an empty Strava answer completes the tile without drawing or complaining', async t => {
    const env = harness(t, async () => new Response(null, { status: 204 }));
    await env.draw();
    assert.equal(env.colored.length, 0); assert.equal(required(env.states.at(-1)).complete, true); assert.equal(env.status().message, '');
});

test('each reason Strava gives no tile reaches the menu as something the user can do', async t => {
    for (const [code, permission, said] of [
        ['strava-permission-required', true, /Allow access/], ['strava-sign-in-required', false, /Open Strava’s heatmap page/],
        ['strava-private-window', false, /private windows/], ['tile-unavailable', false, /couldn’t load/],
    ] as const) {
        const env = harness(t, async () => { throw fail(code); });
        await assert.rejects(env.draw());
        const status = env.status();
        assert.deepEqual([status.error, status.permission], [true, permission]); assert.match(status.message, said);
        // The 3D frame reports through this reader; it must not drop the prompt.
        const stravaPage = needsStravaPage(required(env.states.at(-1)), false), reported = readLayerStatus({ id: 'strava', ...status, stravaPage });
        assert.deepEqual([reported?.permission, reported?.stravaPage], [permission, code === 'strava-sign-in-required']);
    }
});

test('the way to Strava stays through a reload and gives way to anything else', () => {
    const reason = 'strava-sign-in-required' as const;
    assert.equal(needsStravaPage({ pending: true }, true), true); assert.equal(needsStravaPage({ pending: true }, false), false);
    assert.equal(needsStravaPage({}, true), false, 'loaded tiles need nothing');
    assert.equal(needsStravaPage({ error: true }, true), false, 'an ordinary failure offers Retry');
    assert.equal(needsStravaPage({ error: true, reason, retryAt: Date.now() + 60000 }, true), false, 'a limit comes first');
    assert.equal(readLayerStatus({ id: 'land', stravaPage: true })?.stravaPage, false);
});

test('a Strava limit stays visible after its tile scrolls away and stops new requests', async t => {
    const retryAt = Date.now() + 600000; let calls = 0;
    const env = harness(t, async () => { calls++; throw fail('rate-limit', { retryAt }); });
    await assert.rejects(env.draw());
    env.tiles.retain('strava', []);
    assert.deepEqual([env.status().error, env.status().retryAt], [true, retryAt]);
    await assert.rejects(env.draw({ ...tile, x: 664 })); assert.equal(calls, 1);
    assert.equal(env.tiles.retry('strava'), false);
});
