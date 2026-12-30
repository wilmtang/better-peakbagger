// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayTiles, type OverlayActivityState } from '../../src/maps/map-overlay-tiles.ts';
import { needsStravaPage, rasterTileStatus } from '../../src/maps/map-overlay-providers.ts';
import { readLayerStatus } from '../../src/maps/map-layer-protocol.ts';
import { colorStravaTile, stravaSwatch } from '../../src/maps/strava-heatmap.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { STRAVA_GROUPS } from '../../src/maps/strava-sports.ts';
import { required } from '../helpers/required.mts';

const color = (red: number, alpha = 255, sport = 'run') => { const pixel = Uint8ClampedArray.of(red, red, red, alpha); colorStravaTile(pixel, sport); return [...pixel]; };
const tile = { z: 12, x: 663, y: 1442 };

// Records what each canvas draws and at what size.
function harness(t: TestContext, fetchStravaTile?: Parameters<typeof createOverlayTiles>[0]['fetchStravaTile']) {
    const states: OverlayActivityState[] = [], errors: unknown[] = [], cleared: unknown[] = [], drawn: [number, number][] = [], colored: number[][] = [], direct: unknown[] = [];
    const previous = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async () => ({ width: 512, height: 512, close() {} }) as ImageBitmap;
    t.after(() => { if (previous === undefined) Reflect.deleteProperty(globalThis, 'createImageBitmap'); else globalThis.createImageBitmap = previous; });
    const document = { createElement: () => ({ width: 0, height: 0, getContext() {
        const canvas = this as { width: number; height: number };
        return { clearRect() { cleared.push(canvas); }, drawImage() { drawn.push([canvas.width, canvas.height]); },
            getImageData: () => ({ data: Uint8ClampedArray.of(0, 0, 0, 255, 200, 200, 200, 255) }),
            putImageData: (image: { data: Uint8ClampedArray }) => { colored.push([...image.data]); } };
    } }) } as unknown as Document;
    const tiles = createOverlayTiles({ document, fetchStravaTile, retryDelayMs: 0, onActivity: (_id, state) => states.push(state), onError: (_id, error) => errors.push(error),
        fetchImpl: async url => { direct.push(url); throw new Error('Strava must not use the page’s own fetch'); } });
    t.after(() => tiles.dispose());
    return { tiles, states, errors, cleared, drawn, colored, direct, draw: (at = tile, canvas = tiles.canvas()) => tiles.draw('strava', at, canvas),
        status: () => rasterTileStatus('strava', required(states.at(-1))) };
}
const fail = (code: string, extra = {}) => Object.assign(new Error(code), { code, ...extra });
const image = () => new Response(new Uint8Array(8), { headers: { 'content-type': 'image/png' } });

test('the heatmap starts off at 60% and survives settings saved before it existed', () => {
    assert.deepEqual(Schema.mapOverlayState().strava, { enabled: false, opacity: 60 });
    assert.equal((Schema.mapOverlayPreferences({ slope: 20 }) as Record<string, unknown>).strava, 60);
});

test('no activity stays clear, faint paths stay visible and each row shows the colors its group is drawn in', () => {
    assert.equal(color(0)[3], 0); assert.equal(color(200, 0)[3], 0);
    assert.ok(color(1)[3] > 80, 'the faintest path is still visible');
    for (let heat = 2; heat < 256; heat++) assert.ok(color(heat)[3] >= color(heat - 1)[3], `intensity ${heat} never fades`);
    assert.equal(color(255)[3], 255);
    for (const group of STRAVA_GROUPS) for (const id of [group.id, ...group.sports.map(sport => sport.id)]) {
        assert.equal(stravaSwatch(group), `linear-gradient(90deg, ${[0, 128, 255].map(heat => `rgb(${(heat ? color(heat, 255, id) : [...group.ramp[0]]).slice(0, 3).join(', ')})`).join(', ')})`);
    }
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

test('picked sports are drawn into one tile, wide networks first, and ticking one more asks only for it', async t => {
    const asked: string[] = [], env = harness(t, async (_at, { sport }) => { asked.push(sport); return sport === 'water' ? new Response(null, { status: 204 }) : image(); });
    env.tiles.setStravaSports(['winter', 'run', 'water']); await env.draw();
    assert.deepEqual(asked, ['run', 'water', 'winter']);
    assert.deepEqual(env.colored.map(pixels => pixels.slice(4, 7)), [color(200).slice(0, 3), color(200, 255, 'winter').slice(0, 3)]);
    assert.equal(env.tiles.setStravaSports(['water', 'winter', 'run']), false, 'order is not a change');
    assert.equal(env.tiles.setStravaSports(['run', 'winter', 'water', 'ride']), true); await env.draw();
    assert.equal(env.tiles.setStravaSports(['winter']), true); await env.draw();
    assert.deepEqual(asked.slice(3), ['ride'], 'tiles already here are not asked for again');
    await env.draw({ ...tile, x: 664 }); assert.deepEqual(asked.slice(4), ['winter']);
});

test('one missing sport names itself, leaves the others on the map and is the only one retried', async t => {
    let down = true; const asked: string[] = [];
    const env = harness(t, async (_at, { sport }) => { asked.push(sport); if (down && sport === 'sport_NordicSki') throw fail('tile-unavailable'); return image(); });
    env.tiles.setStravaSports(['run', 'sport_NordicSki']); await env.draw();
    assert.deepEqual(required(env.states.at(-1)).failedSports, ['sport_NordicSki']); assert.equal(env.colored.length, 1);
    assert.equal(env.status().message, 'Some winter activity couldn’t load. The rest is still shown.');
    assert.deepEqual(readLayerStatus({ id: 'strava', ...env.status() })?.failedSports, ['sport_NordicSki']);
    assert.equal(env.tiles.failed('strava', tile), true); down = false; asked.length = 0;
    env.tiles.retry('strava'); await env.draw();
    assert.deepEqual(asked, ['sport_NordicSki']); assert.equal(env.status().error, false); assert.deepEqual(env.status().failedSports, []);
});

test('missing access or a limit stops the other sports at once, while loaded ones stay available', async t => {
    for (const failure of [fail('strava-sign-in-required'), fail('rate-limit', { retryAt: Date.now() + 600000 })]) {
        const asked: string[] = []; let refuse = false;
        const env = harness(t, async (_at, { sport }) => { asked.push(sport); if (refuse) throw failure; return image(); });
        await env.draw(); refuse = true; asked.length = 0;
        env.tiles.setStravaSports(['run', 'winter', 'water', 'ride']); await env.draw();
        assert.deepEqual(asked, ['ride'], 'the first refusal answers for the rest');
        assert.equal(required(env.states.at(-1)).partial, true); assert.equal(env.errors.length, 1);
        env.tiles.setStravaSports(['run']); await env.draw();
        assert.equal(asked.length, 1); assert.equal(env.tiles.failed('strava', tile), false, 'a sport can be turned off during a limit');
        // The owner repeats a deadline on every change. That must not stop kept tiles.
        const again = env.draw(); env.tiles.cooldown('strava', (failure as { retryAt?: number }).retryAt); await again;
    }
});

test('a sport that was turned off leaves the map even when nothing can replace it', async t => {
    let down = false; const env = harness(t, async () => { if (down) throw fail('tile-unavailable'); return image(); });
    const canvas = env.tiles.canvas(); await env.draw(tile, canvas); down = true; env.cleared.length = 0;
    env.tiles.setStravaSports(['run', 'winter']); await env.draw(tile, canvas); env.cleared.length = 0;
    env.tiles.setStravaSports(['water']); await assert.rejects(env.draw(tile, canvas));
    assert.ok(env.cleared.includes(canvas));
    const kept = env.tiles.canvas(); down = false; env.tiles.setStravaSports(['ride']); await env.draw({ ...tile, x: 1 }, kept); down = true; env.cleared.length = 0;
    env.tiles.setStravaSports(['ride', 'winter']); await assert.rejects(env.draw({ ...tile, x: 2 }, kept));
    assert.equal(env.cleared.includes(kept), false, 'a picked sport is not wiped by a failed reload');
});

test('a limit met by one tile lets the others finish with what they have', async t => {
    let limited = false; const asked: string[] = [], retryAt = Date.now() + 600000;
    const env = harness(t, async (_at, { sport }) => { asked.push(sport); if (limited) throw fail('rate-limit', { retryAt }); return image(); });
    const shown = Array.from({ length: 8 }, (_, i) => ({ at: { ...tile, x: tile.x + i }, canvas: env.tiles.canvas() }));
    const redraw = () => Promise.allSettled(shown.map(({ at, canvas }) => env.draw(at, canvas)));
    await redraw(); limited = true; asked.length = 0; env.colored.length = 0;
    env.tiles.setStravaSports(['run', 'winter']);
    assert.ok((await redraw()).every(result => result.status === 'fulfilled'), 'foot stays on every tile');
    assert.equal(env.colored.length, 8); assert.ok(asked.length <= 4, 'only requests already allowed to start are sent'); assert.equal(env.errors.length, 1);
    env.cleared.length = 0; env.tiles.setStravaSports(['ride']);
    assert.ok((await redraw()).every(result => result.status === 'rejected'));
    assert.ok(shown.every(({ canvas }) => env.cleared.includes(canvas)), 'foot leaves every tile once it is turned off');
});

test('a sixth sport over a large window asks only for itself', async t => {
    const asked: string[] = [], env = harness(t, async (_at, { sport }) => { asked.push(sport); return image(); });
    const five = ['run', 'winter', 'sport_RockClimbing', 'ride', 'sport_Kayaking'], view = Array.from({ length: 160 }, (_, i) => ({ ...tile, x: tile.x + i % 16, y: tile.y + (i >> 4) }));
    const redraw = async () => { for (const at of view) await env.draw(at); };
    env.tiles.setStravaSports(five); await redraw(); assert.equal(asked.length, 800); asked.length = 0;
    env.tiles.setStravaSports([...five, 'sport_Canoeing']); await redraw();
    assert.equal(asked.length, 160); assert.ok(asked.every(sport => sport === 'sport_Canoeing'));
});

test('a tile that never started still gets a readable message', () => {
    assert.equal(rasterTileStatus('strava', { error: true, partial: true, failedSports: [] }).message, 'Some activity couldn’t load. The rest is still shown.');
});

test('tiles drawn again outlive older ones when the store is full', async t => {
    const asked: number[] = [], env = harness(t, async at => { asked.push(at.x); return image(); });
    for (let x = 0; x < 1600; x++) await env.draw({ ...tile, x });
    await env.draw({ ...tile, x: 0 }); await env.draw({ ...tile, x: 1600 }); asked.length = 0;
    await env.draw({ ...tile, x: 0 }); assert.deepEqual(asked, [], 'the tile in view is kept');
    await env.draw({ ...tile, x: 1 }); assert.deepEqual(asked, [1], 'the least recently drawn one went');
});

test('a second try stops at a limit another tile met first', async t => {
    const asked: number[] = [], retryAt = Date.now() + 600000; let limit!: () => void;
    const env = harness(t, (at) => { asked.push(at.x); return at.x === 1 ? Promise.resolve().then(() => { limit(); throw fail('temporary', { transient: true }); })
        : new Promise((_resolve, reject) => { limit = () => reject(fail('rate-limit', { retryAt })); }); });
    const results = await Promise.allSettled([env.draw({ ...tile, x: 2 }), env.draw({ ...tile, x: 1 })]);
    assert.ok(results.every(result => result.status === 'rejected')); assert.deepEqual(asked.sort(), [1, 2]);
});

test('missing access marks no sport as failed', async t => {
    for (const code of ['strava-permission-required', 'strava-sign-in-required', 'strava-private-window']) {
        const env = harness(t, async () => { throw fail(code); }); await assert.rejects(env.draw());
        assert.deepEqual(env.status().failedSports, [], code); assert.equal(env.status().error, true);
    }
});
