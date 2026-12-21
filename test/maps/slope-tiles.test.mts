// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { slopePng } from '../helpers/slope-png.mts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createOverlayQueue } from '../../src/maps/map-overlay-tiles.ts';
import { createSlopeTiles } from '../../src/maps/slope-tiles.ts';
import { slopeField, slopePatches } from '../../src/maps/slope-grid.ts';
import { readSlopeImage, validateSlopeImage } from '../../src/maps/slope-image.ts';
import { deferred } from '../helpers/deferred.mts';
import { snowMapDem } from '../../scripts/verify-snow-map-fixture.mts';

const tile = {z: 12, x: 675, y: 1421}, signal = new AbortController().signal;
const pixels = new Uint8ClampedArray(256 * 256 * 4);
for (let k = 0; k < pixels.length; k += 4) { pixels[k] = 128; pixels[k + 3] = 255; }
const tick = () => new Promise(resolve => setImmediate(resolve));
const options = () => ({source: 'aws' as const, acquire: createOverlayQueue(), retryDelayMs: 0});

test('a shared missing corner leaves interiors valid and retry reuses good inputs', async () => {
    const calls = new Map<string, number>();
    const tiles = createSlopeTiles({...options(), read: async patch => {
        const tries = (calls.get(patch.url) ?? 0) + 1;
        calls.set(patch.url, tries);
        if (patch.url.endsWith('/676/1420.png') && tries < 3) throw new TypeError('temporary');
        return pixels;
    }});
    const outputs = [tile, {...tile, x: 676}];
    const initial = await Promise.all(outputs.map(coord => tiles.draw(coord, signal)));
    assert.equal(initial[0].partial, true);
    assert.deepEqual(initial[0].missing, initial[1].missing);
    assert.equal(initial[0].field.angles.filter(Number.isNaN).length, 1);
    assert.equal(initial[1].field.angles.filter(Number.isNaN).length, 256);
    assert.equal(calls.size, 12);
    assert.equal(tiles.retry(), true);
    const fixed = await Promise.all(outputs.map(coord => tiles.draw(coord, signal)));
    assert.ok(fixed.every(item => !item.missing.length && item.field.angles.every(n => n === 0)));
    assert.equal([...calls.values()].reduce((a,b) => a+b), 14);
    tiles.dispose();
    assert.equal(tiles.stats.used, 0);
});

test('wrapped copies share a flight until the last owner cancels, including queued demand', async () => {
    const held = deferred<Uint8ClampedArray>(), signals: AbortSignal[] = [];
    const tiles = createSlopeTiles({...options(), read: async (_, stop) => { signals.push(stop); return held.promise; }});
    const first = new AbortController();
    const jobs = Array.from({length: 20}, (_, i) => tiles.draw({...tile, x: 675 + i * 4096}, i ? signal : first.signal));
    const ended = Promise.all(jobs.map(job => assert.rejects(job, {name: 'AbortError'})));
    await tick();
    assert.equal(signals.length, 4);
    first.abort(); await tick();
    assert.ok(signals.every(stop => !stop.aborted));
    tiles.dispose();
    await ended;
    assert.ok(signals.every(stop => stop.aborted));
    held.resolve(pixels); await tick();
    assert.equal(tiles.stats.inputs + tiles.stats.waiting + tiles.stats.active + tiles.stats.used, 0);
});

test('a 429 or incoming cooldown blocks retries and aborts current neighbors', async () => {
    for (const incoming of [false, true]) {
        const until = Date.now() + 120000, held = deferred<Uint8ClampedArray>();
        let reads = 0;
        const tiles = createSlopeTiles({...options(), read: async () => {
            if (++reads === 1 && !incoming) throw Object.assign(new Error('busy'), {code: 'rate-limit', retryAt: until});
            return held.promise;
        }});
        const pending = tiles.draw(tile, signal);
        await tick();
        if (incoming) tiles.cooldown(until);
        assert.equal((await pending).retryAt, until);
        tiles.cooldown(until - 100);
        assert.equal(tiles.retry(), false);
        await assert.rejects(tiles.draw(tile, signal), {code: 'rate-limit', retryAt: until});
        held.resolve(pixels); await tick();
        assert.equal(reads, 4);
        assert.equal(tiles.stats.used, 0);
        tiles.dispose();
    }
});

test('more than 128 dependencies drain alongside another overlay within four slots and a bounded cache', async () => {
    const acquire = createOverlayQueue(), urls = new Set<string>();
    let active = 0, peak = 0;
    const tiles = createSlopeTiles({...options(), acquire, cacheBytes: pixels.byteLength * 5,
        compute: async () => slopeField(), read: async patch => {
            peak = Math.max(peak, ++active);
            urls.add(patch.url);
            await tick(); active--;
            return pixels;
        }});
    const jobs = Array.from({length: 16}, (_, i) => tiles.draw({...tile, x: 675 + i * 3}, signal));
    await tick();
    const release = await acquire(signal);
    assert.ok(active < 4 && tiles.stats.waiting > 0);
    release();
    assert.ok((await Promise.all(jobs)).every(result => result.missing.length === 0));
    assert.equal(peak, 4);
    assert.equal(urls.size, 144);
    assert.equal(tiles.stats.used, 5 * pixels.byteLength);
    tiles.dispose();
});

test('wrong native dimensions, truncated or lossy inputs and over-budget streams fail before decoding', async () => {
    validateSlopeImage(snowMapDem, 512);
    for (const offset of [0, 4, 15, 16, 20, 21]) {
        const bad = Buffer.from(snowMapDem); bad[offset] ^= 1;
        assert.throws(() => validateSlopeImage(bad, 512));
    }
    assert.throws(() => validateSlopeImage(snowMapDem, 256));
    const patch = slopePatches('aws', tile)[0];
    for (const bytes of [new Uint8Array(1048577), snowMapDem]) {
        await assert.rejects(readSlopeImage(patch, signal, async (_, init) => {
            assert.equal(init?.credentials, 'omit');
            assert.equal(init?.referrerPolicy, 'no-referrer');
            assert.equal(init?.redirect, 'error');
            return new Response(bytes, {headers: {'content-type':'image/png'}});
        }), /Invalid elevation tile/);
    }
});

test('simultaneous limits keep the longest provider deadline after cancellation', async () => {
    const now = Date.now();
    let count = 0;
    const tiles = createSlopeTiles({...options(), read: async () => {
        throw Object.assign(new Error('busy'), {code: 'rate-limit', retryAt: now + ++count * 60000});
    }});
    await tiles.draw(tile, signal);
    assert.equal(tiles.stats.retryAt, now + 240000);
    tiles.dispose();
});

test('a saturated overlay queue delays admission without poisoning source results', async () => {
    const acquire = createOverlayQueue(), held = await Promise.all(Array.from({length: 4}, () => acquire(signal)));
    const waiting = Array.from({length: 128}, () => acquire(signal).then(release => release()));
    const tiles = createSlopeTiles({...options(), acquire, read: async () => pixels});
    const result = tiles.draw(tile, signal);
    await tick();
    held.forEach(release => release());
    await Promise.all(waiting);
    assert.equal((await result).missing.length, 0);
    tiles.dispose();
});

test('disposal releases all draws even with an unresponsive compute worker', async () => {
    const started = deferred<void>(), held = deferred<ReturnType<typeof slopeField>>();
    const tiles = createSlopeTiles({...options(), read: async () => pixels, compute: async () => {
        started.resolve(); return held.promise;
    }});
    const jobs = Array.from({length: 6}, () => assert.rejects(tiles.draw(tile, signal), {name: 'AbortError'}));
    await started.promise;
    tiles.dispose();
    await Promise.all(jobs);
    assert.equal(tiles.stats.active, 0);
    held.resolve(slopeField());
});

test('the PNG decoder rejects bit corruption in header, data and end checksums', () => {
    const png = slopePng(new Uint8Array(pixels));
    validateSlopeImage(png, 256);
    for (const offset of [29, 48, png.length - 1]) {
        const bad = Buffer.from(png);
        bad[offset] ^= 1;
        assert.throws(() => validateSlopeImage(bad, 256));
    }
});
