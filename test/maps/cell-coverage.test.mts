// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { CELL_CARRIERS, cellPointTile, cellReported, cellSourceTile, cellStatusText, cellSummary, cellTileUrl, createCellMasks, fetchCellMask,
    paintCellTile, readCellMask, type CellMask } from '../../src/maps/cell-coverage.ts';
import { createOverlayTiles, type OverlayActivityState, type OverlayTileError } from '../../src/maps/map-overlay-tiles.ts';
import { mapOverlayCoverage, rasterTileStatus } from '../../src/maps/map-overlay-providers.ts';
import { CellCarrierLayer, createInspectionLayers, ServiceBusyError, type LayerInspectionContext } from '../../src/maps/map-layer-inspection.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { CELL_EDGES, cellCarrierOf, cellPixels, cellResponse, stubCellCanvas } from '../helpers/cell-tiles.mts';

const [ATT, TMO, VZW] = CELL_CARRIERS;
const tileAt = (z: number, latitude: number, longitude: number) => ({ z, x: Math.floor((longitude + 180) / 360 * 2 ** z),
    y: Math.floor((1 - Math.asinh(Math.tan(latitude * Math.PI / 180)) / Math.PI) / 2 * 2 ** z) });
const RAINIER = tileAt(10, 46.85, -121.76), solid = new Uint8Array(65536).fill(255);
const paint = (tile: { z: number; x: number; y: number }, masks: CellMask[]) => {
    const pixels = new Uint8ClampedArray(262144); paintCellTile(tile, masks.map((mask, i) => ({ carrier: CELL_CARRIERS[i], mask })), pixels);
    return (x: number, y: number) => [...pixels.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 4)];
};
const opaque = (color: readonly number[]) => [...color, 255], CLEAR = [0, 0, 0, 0];

test('menu carriers and drawn carriers are the same list', () => {
    assert.deepEqual(CELL_CARRIERS.map(carrier => carrier.id), [...Schema.MAP_CARRIER_IDS]);
});
test('displayed tiles map to published ones, and to none past a carrier’s extent', () => {
    assert.deepEqual(cellSourceTile({ z: 15, x: 5299, y: 11519 }), { z: 13, x: 1324, y: 2879 });
    assert.deepEqual(cellSourceTile({ z: 10, x: 164 - 1024, y: 358 }), { z: 10, x: 164, y: 358 }, 'a wrapped world reads the same tile');
    assert.match(cellTileUrl(VZW, { z: 10, x: 164, y: 358 }), /Verizon_LTE_Data\/MapServer\/tile\/10\/358\/164$/);
    for (const carrier of CELL_CARRIERS) assert.equal(cellReported(carrier, RAINIER), true);
    // Measured 2026-12-29: these are the tiles the services publish or refuse.
    const anchorage = tileAt(13, 61.2, -149.9), sanJuan = tileAt(13, 18.4, -66.05);
    assert.deepEqual(CELL_CARRIERS.map(carrier => cellReported(carrier, anchorage)), [true, false, true]);
    assert.deepEqual(CELL_CARRIERS.map(carrier => cellReported(carrier, sanJuan)), [false, true, false]);
});
test('coverage reaches the 50 states and Puerto Rico, not Guam or Canada', () => {
    const at = (latitude: number, longitude: number) => mapOverlayCoverage([longitude - .1, latitude - .1, longitude + .1, latitude + .1])?.cell;
    for (const [latitude, longitude] of [[46.85, -121.76], [61.2, -149.9], [19.8, -155.5], [18.2, -66.5]]) assert.equal(at(latitude, longitude), true);
    for (const [latitude, longitude] of [[13.4, 144.7], [51.2, -115.6], [45.9, 7.6]]) assert.equal(at(latitude, longitude), false);
});
test('a mask is the published alpha, and any other image is refused', () => {
    const mask = readCellMask(cellPixels('att', x => x < 10), ATT)!;
    assert.equal(mask[9], 255); assert.equal(mask[10], 0);
    assert.equal(readCellMask(new Uint8ClampedArray(262144), ATT), null);
    // Live tiles brighten toward their soft edges. Rejecting those loses most of the map.
    for (const carrier of CELL_CARRIERS) {
        const pixels = new Uint8ClampedArray(262144); CELL_EDGES[carrier.id].forEach((color, i) => pixels.set(color, i * 4));
        assert.deepEqual([...readCellMask(pixels, carrier)!.slice(0, 11)], [255, 230, 204, 178, 153, 128, 102, 77, 51, 25, 0], carrier.label);
        for (const other of CELL_CARRIERS) if (other !== carrier) assert.throws(() => readCellMask(pixels, other), /Unexpected/);
        assert.throws(() => readCellMask(pixels.map((value, i) => i % 4 === 3 ? value : 255), carrier), /Unexpected/, 'white with soft edges is still not coverage');
    }
    // Canvas blocking returns opaque white, which would claim signal everywhere.
    assert.throws(() => readCellMask(new Uint8ClampedArray(262144).fill(255), ATT), /Unexpected/);
    assert.throws(() => readCellMask(cellPixels('vzw'), ATT), /Unexpected/);
});
test('one carrier is solid, and several share touching stripes of equal width', () => {
    for (const [z, width] of [[9, 6], [11, 6], [12, 8], [16, 8]]) {
        const tile = tileAt(z, 46.85, -121.76), one = paint(tile, [null, solid]);
        for (let x = 0; x < 256; x++) assert.deepEqual(one(x, 5), opaque(TMO.color));
        for (const [masks, carriers] of [[[solid, null, solid], [ATT, VZW]], [[solid, solid, solid], [ATT, TMO, VZW]]] as const) {
            const read = paint(tile, [...masks]), row = Array.from({ length: 256 }, (_, x) => carriers.findIndex(carrier => opaque(carrier.color).join() === read(x, 5).join()));
            assert.ok(!row.includes(-1), `z${z}: a covered pixel is never clear`);
            const starts = row.flatMap((lane, x) => x && lane !== row[x - 1] ? [x] : []);
            for (let i = 1; i < starts.length; i++) { assert.equal(starts[i] - starts[i - 1], width, `z${z}`); assert.equal(row[starts[i]], (row[starts[i - 1]] + 1) % carriers.length, 'in menu order'); }
        }
    }
});
test('carrier colors differ in lightness, not only in hue', () => {
    const lightness = CELL_CARRIERS.map(({ color }) => { const [r, g, b] = color.map(value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 116 * Math.cbrt(0.2126 * r + 0.7152 * g + 0.0722 * b) - 16; }).sort((a, b) => a - b);
    for (let i = 1; i < lightness.length; i++) assert.ok(lightness[i] - lightness[i - 1] > 25, `${lightness.map(Math.round)}`);
});
test('stripes continue across tile edges at every zoom', () => {
    for (const z of [8, 10, 12, 13, 16]) for (const masks of [[solid, solid], [solid, solid, solid]]) {
        const tile = tileAt(z, 46.85, -121.76), here = paint(tile, masks), right = paint({ ...tile, x: tile.x + 1 }, masks), below = paint({ ...tile, y: tile.y + 1 }, masks);
        // A 45° stripe keeps its color one pixel right and one pixel up.
        for (let at = 1; at < 256; at++) {
            assert.deepEqual(right(0, at - 1), here(255, at), `z${z} right edge`);
            assert.deepEqual(below(at - 1, 0), here(at, 255), `z${z} lower edge`);
        }
    }
});
test('views past the last published zoom enlarge the right part of its mask', () => {
    const quarter = new Uint8Array(65536); for (let y = 128; y < 256; y++) quarter.fill(255, y * 256 + 128, y * 256 + 256);
    const parent = tileAt(13, 46.85, -121.76), child = (dx: number, dy: number) => paint({ z: 14, x: parent.x * 2 + dx, y: parent.y * 2 + dy }, [quarter]);
    assert.deepEqual(child(1, 1)(40, 40), opaque(ATT.color)); assert.deepEqual(child(0, 0)(200, 200), CLEAR); assert.deepEqual(child(1, 0)(200, 200), CLEAR);
});
test('tiles share one mask request, which stops only when none of them waits', async () => {
    const signals: AbortSignal[] = [], finish: ((mask: CellMask) => void)[] = [];
    const masks = createCellMasks((_carrier, _tile, signal) => { signals.push(signal); return new Promise(resolve => finish.push(resolve)); }, 2);
    const first = new AbortController(), second = new AbortController(), aborted = (promise: Promise<CellMask>) => assert.rejects(promise, { name: 'AbortError' });
    const a = masks.read(ATT, RAINIER, first.signal), b = masks.read(ATT, RAINIER, second.signal);
    assert.equal(signals.length, 1);
    first.abort(); await aborted(a); assert.equal(signals[0].aborted, false);
    finish[0](solid); assert.equal(await b, solid);
    assert.equal(await masks.read(ATT, RAINIER, new AbortController().signal), solid); assert.equal(signals.length, 1, 'a loaded mask is reused');
    const third = new AbortController(), c = masks.read(TMO, RAINIER, third.signal);
    third.abort(); await aborted(c); assert.equal(signals[1].aborted, true);
    void masks.read(TMO, RAINIER, new AbortController().signal); assert.equal(signals.length, 3, 'a cancelled request is not reused');
});
test('a mask request is anonymous, refuses redirects, retries once and rejects oversized or odd tiles', async t => {
    stubCellCanvas(t); const options: RequestInit[] = [], signal = new AbortController().signal;
    const mask = await fetchCellMask(ATT, RAINIER, { signal, retryDelayMs: 0, fetchImpl: async (_url, init) => {
        options.push(init!); if (options.length === 1) throw new TypeError('Failed to fetch'); return cellResponse(cellPixels('att')); } });
    assert.equal(options.length, 2); assert.equal(mask![0], 255);
    for (const init of options) assert.deepEqual([init.credentials, init.referrerPolicy, init.redirect], ['omit', 'no-referrer', 'error']);
    const load = (fetchImpl: typeof fetch) => fetchCellMask(ATT, RAINIER, { signal, retryDelayMs: 0, fetchImpl });
    await assert.rejects(load(async () => new Response(new Uint8Array(1024 * 1024 + 1), { headers: { 'content-type': 'image/png' } })), /too large/);
    const decode = globalThis.createImageBitmap;
    globalThis.createImageBitmap = (async () => ({ width: 512, height: 512, close() {} })) as unknown as typeof createImageBitmap;
    try { await assert.rejects(load(async () => cellResponse(cellPixels('att'))), /Unexpected/); } finally { globalThis.createImageBitmap = decode; }
});
test('the oldest masks make room for new ones', async () => {
    let loads = 0; const masks = createCellMasks(async () => { loads++; return solid; }, 2), read = (x: number) => masks.read(ATT, { ...RAINIER, x }, new AbortController().signal);
    await read(1); await read(2); await read(1); await read(3); assert.equal(loads, 3);
    await read(1); assert.equal(loads, 3, 'a mask used again stays'); await read(2); assert.equal(loads, 4);
});

const surface = () => {
    const state = { pixels: new Uint8ClampedArray(262144) };
    const canvas = { width: 256, height: 256, getContext: () => ({ clearRect() {}, createImageData: () => ({ data: new Uint8ClampedArray(262144) }),
        putImageData(image: { data: Uint8ClampedArray<ArrayBuffer> }) { state.pixels = image.data; }, drawImage() {} }) };
    return { state, document: { createElement: () => canvas } as unknown as Document };
};
const drawn = (pixels: Uint8ClampedArray) => { const colors = new Set<string>(); for (let i = 0; i < 1024; i += 4) if (pixels[i + 3]) colors.add([...pixels.subarray(i, i + 3)].join()); return colors; };

test('a carrier that fails is named while the others stay drawn, and Retry asks only for it', async t => {
    stubCellCanvas(t); const { state, document } = surface(), activity: OverlayActivityState[] = [], errors: OverlayTileError[] = [], asked: string[] = []; let broken = true;
    const tiles = createOverlayTiles({ document, retryDelayMs: 0, onActivity: (_id, next) => activity.push(next), onError: (_id, error) => errors.push(error), fetchImpl: async url => {
        const carrier = cellCarrierOf(url)!; asked.push(carrier);
        return broken && carrier === 'vzw' ? new Response('', { status: 404 }) : cellResponse(cellPixels(carrier)); } });
    await tiles.draw('cell', RAINIER, tiles.canvas());
    assert.deepEqual(drawn(state.pixels), new Set([ATT.color.join(), TMO.color.join()]));
    assert.deepEqual(activity.at(-1), { pending: false, error: true, partial: true, complete: false, carriers: { vzw: 'failed' } });
    assert.equal(rasterTileStatus('cell', activity.at(-1)!).message, 'Verizon coverage didn’t load.');
    assert.equal(tiles.failed('cell', RAINIER), true);
    broken = false; asked.length = 0; assert.equal(tiles.retry('cell'), true);
    await tiles.draw('cell', RAINIER, tiles.canvas());
    assert.deepEqual(asked, ['vzw']); assert.equal(drawn(state.pixels).size, 3);
    assert.deepEqual(activity.at(-1), { pending: false, error: false, partial: false, complete: true, carriers: {} });
    tiles.dispose();
});
test('empty tiles past a carrier’s data never soften its failure to partly loaded', async t => {
    stubCellCanvas(t); const { document } = surface(), activity: OverlayActivityState[] = []; let requests = 0;
    const tiles = createOverlayTiles({ document, retryDelayMs: 0, onActivity: (_id, next) => activity.push(next), fetchImpl: async () => { requests++; return new Response('', { status: 404 }); } });
    tiles.setCarriers(['tmo']);
    await tiles.draw('cell', tileAt(10, 61.2, -149.9), tiles.canvas()); assert.equal(requests, 0, 'nothing is published here, so nothing is asked');
    assert.equal(activity.at(-1)!.error, false);
    await assert.rejects(tiles.draw('cell', RAINIER, tiles.canvas()));
    assert.equal(activity.at(-1)!.partial, false); assert.deepEqual(activity.at(-1)!.carriers, { tmo: 'failed' });
    assert.equal(rasterTileStatus('cell', activity.at(-1)!).message, 'Coverage didn’t load.');
    tiles.dispose();
});
test('a rate limit keeps loaded carriers and pauses the shared host', async t => {
    stubCellCanvas(t); const { state, document } = surface(), errors: OverlayTileError[] = []; let requests = 0;
    const tiles = createOverlayTiles({ document, retryDelayMs: 0, onError: (_id, error) => errors.push(error), fetchImpl: async url => { requests++;
        return cellCarrierOf(url) === 'tmo' ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : cellResponse(cellPixels(cellCarrierOf(url)!)); } });
    await tiles.draw('cell', RAINIER, tiles.canvas());
    assert.deepEqual(drawn(state.pixels), new Set([ATT.color.join(), VZW.color.join()]));
    assert.equal(errors[0].code, 'rate-limit'); assert.ok(errors[0].retryAt! > Date.now() + 60000);
    await assert.rejects(tiles.draw('cell', { ...RAINIER, x: RAINIER.x + 1 }, tiles.canvas())); assert.equal(requests, 3);
    assert.equal(tiles.retry('cell'), false); tiles.dispose();
});
/** Answers `limited` with a 429 at once and holds every other request until it is aborted or released. */
const slowHost = (limited?: string) => {
    const asked: string[] = [], stopped: string[] = [], waiting: (() => void)[] = [];
    const fetchImpl = ((url: string, options: RequestInit) => {
        const id = cellCarrierOf(url)!; asked.push(id);
        if (id === limited) return Promise.resolve(new Response('', { status: 429, headers: { 'retry-after': '120' } }));
        return new Promise<Response>((resolve, reject) => {
            waiting.push(() => resolve(cellResponse(cellPixels(id))));
            options.signal!.addEventListener('abort', () => { stopped.push(id); reject(new DOMException('Cancelled.', 'AbortError')); });
        });
    }) as typeof fetch;
    return { asked, stopped, fetchImpl, release() { waiting.splice(0).forEach(send => send()); } };
};
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
test('a limit pauses the layer before slower carriers answer, even if its tile has left', async t => {
    stubCellCanvas(t); const host = slowHost('tmo'), errors: OverlayTileError[] = [], leaving = new AbortController();
    const next = createOverlayTiles({ document: surface().document, retryDelayMs: 0, onError: (_id, error) => errors.push(error), fetchImpl: host.fetchImpl });
    next.setCarriers(['att']); const other = next.draw('cell', { ...RAINIER, x: RAINIER.x + 1 }, next.canvas()); void other.catch(() => {}); await settle();
    next.cooldown('cell', Date.now() + 60000); await assert.rejects(other, { code: 'rate-limit' }); assert.ok(host.stopped.includes('att'), 'work already under way stops');
    assert.equal(next.failed('cell', { ...RAINIER, x: RAINIER.x + 1 }), true, 'and leaves a reported hole'); next.dispose();
    const last = createOverlayTiles({ document: surface().document, retryDelayMs: 0, onError: (_id, error) => errors.push(error), fetchImpl: host.fetchImpl });
    const first = last.draw('cell', RAINIER, last.canvas(), leaving.signal); void first.catch(() => {}); await settle();
    assert.deepEqual(errors.map(error => error.code), ['rate-limit'], 'reported once, while the other carriers are still loading');
    leaving.abort(); await assert.rejects(first); const before = host.asked.length;
    await assert.rejects(last.draw('cell', { ...RAINIER, x: RAINIER.x + 2 }, last.canvas()), { code: 'rate-limit' });
    assert.equal(host.asked.length, before); last.dispose();
});
test('holes left by a limit stay reported after it ends, until something draws them', async t => {
    stubCellCanvas(t); let limited = true; const activity: OverlayActivityState[] = [], [a, b, c] = [0, 1, 2].map(i => ({ ...RAINIER, x: RAINIER.x + i }));
    const tiles = createOverlayTiles({ document: surface().document, retryDelayMs: 0, onActivity: (_id, next) => activity.push(next),
        fetchImpl: (async (url: string) => limited ? new Response('', { status: 429, headers: { 'retry-after': '1' } }) : cellResponse(cellPixels(cellCarrierOf(url)!))) as typeof fetch });
    for (const tile of [a, b]) await assert.rejects(tiles.draw('cell', tile, tiles.canvas()), { code: 'rate-limit' });
    await new Promise(resolve => setTimeout(resolve, 1050)); limited = false;
    tiles.forget('cell', a); await tiles.draw('cell', c, tiles.canvas());
    assert.equal(tiles.failed('cell', b), true); assert.equal(activity.at(-1)!.error, true, 'the hole never reads as an area without coverage');
    assert.equal(tiles.retry('cell'), true); await tiles.draw('cell', b, tiles.canvas()); assert.equal(activity.at(-1)!.error, false); tiles.dispose();
});
test('a tile missing a carrier says so again when the map brings it back from its own cache', async t => {
    stubCellCanvas(t); const activity: OverlayActivityState[] = [], other = { ...RAINIER, x: RAINIER.x + 1 }; let failing = true;
    const tiles = createOverlayTiles({ document: surface().document, retryDelayMs: 0, onActivity: (_id, next) => activity.push(next),
        fetchImpl: (async (url: string) => failing && cellCarrierOf(url) === 'att' ? new Response('', { status: 404 }) : cellResponse(cellPixels(cellCarrierOf(url)!))) as typeof fetch });
    await tiles.draw('cell', RAINIER, tiles.canvas()); failing = false; await tiles.draw('cell', other, tiles.canvas());
    tiles.retain('cell', [other]); assert.equal(activity.at(-1)!.error, false, 'out of view, it is not this view’s problem');
    tiles.retain('cell', [other, RAINIER]); assert.deepEqual(activity.at(-1)!.carriers, { att: 'partial' }); assert.equal(activity.at(-1)!.error, true);
    tiles.retain('cell', [other]); await tiles.draw('cell', RAINIER, tiles.canvas()); tiles.retain('cell', [other, RAINIER]);
    assert.equal(activity.at(-1)!.error, false, 'drawing it again clears the old failure'); tiles.dispose();
});
test('changing carriers cancels the old selection and draws only the new one', async t => {
    stubCellCanvas(t); const { state, document } = surface(), host = slowHost();
    const tiles = createOverlayTiles({ document, fetchImpl: host.fetchImpl });
    const old = tiles.draw('cell', RAINIER, tiles.canvas()); void old.catch(() => {}); await settle();
    assert.equal(tiles.setCarriers(['vzw']), true); assert.equal(tiles.setCarriers(['vzw']), false);
    await assert.rejects(old, { name: 'AbortError' }); assert.deepEqual(host.stopped, ['att', 'tmo', 'vzw']); host.asked.length = 0;
    const drawing = tiles.draw('cell', RAINIER, tiles.canvas()); await settle(); host.release(); await drawing;
    assert.deepEqual(host.asked, ['vzw']); assert.deepEqual(drawn(state.pixels), new Set([VZW.color.join()])); tiles.dispose();
});
test('status and row text name what is selected and what is missing', () => {
    assert.deepEqual([['att', 'tmo', 'vzw'], ['tmo', 'vzw'], ['att'], []].map(cellSummary), ['3 carriers', '2 carriers', 'AT&T', 'No carriers']);
    const failed = (carriers: Record<string, 'failed' | 'partial'>) => cellStatusText({ error: true, partial: true, carriers });
    assert.equal(failed({ att: 'failed', vzw: 'failed' }), 'AT&T and Verizon coverage didn’t load.');
    assert.equal(failed({ vzw: 'partial' }), 'Some Verizon coverage didn’t load.');
    assert.equal(failed({ att: 'partial', tmo: 'partial', vzw: 'failed' }), 'Some coverage didn’t load, so it’s missing here.');
    assert.equal(cellStatusText({ pending: true }), 'Loading coverage…'); assert.equal(cellStatusText({}), '');
});

const context = (patch: Partial<LayerInspectionContext> = {}): LayerInspectionContext => ({ state: Schema.mapOverlayState({ cell: { enabled: true } }),
    landTypes: [], carriers: ['att', 'vzw'], statuses: {}, zoom: 9, coverage: {}, ...patch });
const point = { latitude: 46.85, longitude: -121.76, x: 0, y: 0 }, live = () => new AbortController().signal;
test('a right-click reads the exact published pixel for each selected carrier', async t => {
    stubCellCanvas(t); const { tile, pixel } = cellPointTile(point), urls: string[] = [];
    const layer = new CellCarrierLayer(ATT, async url => { urls.push(String(url)); return cellResponse(cellPixels('att', (x, y) => y * 256 + x === pixel)); });
    assert.deepEqual({ z: tile.z, x: tile.x, y: tile.y }, tileAt(13, 46.85, -121.76));
    assert.equal((await layer.rightClick(point, context(), live())).value, 'Reported');
    assert.equal((await layer.rightClick({ ...point, longitude: -121.7598 }, context(), live())).value, 'Not reported');
    assert.equal(urls[0], cellTileUrl(ATT, tile), 'the request names a tile, never the clicked coordinates');
    assert.equal(new CellCarrierLayer(TMO, fetch).applicable(context(), point), false, 'an unselected carrier has no reading');
    for (const patch of [{ zoom: 7 }, { coverage: { cell: false } }, { carriers: [] }]) assert.equal(layer.applicable(context(patch), point), false);
});
test('a failed, busy, foreign or unpublished point never reads as a carrier’s answer', async t => {
    stubCellCanvas(t); let requests = 0, status = 500;
    const reply = async () => { requests++; return new Response('', { status }); };
    const layer = new CellCarrierLayer(VZW, reply as typeof fetch);
    status = 404; assert.equal((await layer.rightClick(point, context(), live())).value, 'Didn’t load');
    status = 429; await assert.rejects(layer.rightClick(point, context(), live()), ServiceBusyError);
    const before = requests; await assert.rejects(layer.rightClick(point, context(), live()), ServiceBusyError); assert.equal(requests, before, 'a known deadline is kept');
    const canada = { ...point, latitude: 51.2, longitude: -115.6 }, alaska = { ...point, latitude: 61.2, longitude: -149.9 };
    assert.equal((await layer.rightClick(canada, context(), live())).value, 'No data');
    assert.equal((await new CellCarrierLayer(TMO, reply as typeof fetch).rightClick(alaska, context({ carriers: ['tmo'] }), live())).value, 'Not reported');
    assert.equal(requests, before);
});
test('one carrier’s limit holds the other readings, and so does the map’s own', async t => {
    stubCellCanvas(t); let requests = 0;
    const layers = createInspectionLayers((async () => { requests++; return new Response('', { status: 429, headers: { 'retry-after': '120' } }); }) as typeof fetch).filter(layer => layer.id.startsWith('cell:'));
    const all = context({ carriers: ['att', 'tmo', 'vzw'] });
    await assert.rejects(layers[0].rightClick(point, all, live()), ServiceBusyError); assert.equal(requests, 1);
    for (const layer of layers) await assert.rejects(layer.rightClick(point, all, live()), ServiceBusyError); assert.equal(requests, 1);
    const fresh = new CellCarrierLayer(ATT, (async () => { requests++; return cellResponse(cellPixels('att')); }) as typeof fetch);
    await assert.rejects(fresh.rightClick(point, context({ statuses: { cell: { retryAt: Date.now() + 60000 } } }), live()), ServiceBusyError); assert.equal(requests, 1);
});
