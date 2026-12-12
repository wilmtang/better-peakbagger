// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { terrainCache } from '../../src/terrain/terrain-cache.ts';
import { createPeakTerrain } from '../../src/maps/standalone/peak-map-terrain.ts';
import { deferred } from '../helpers/deferred.mts';

type Reader = ReturnType<typeof terrainCache.create>;

for (const stop of ['none', 'abort', 'reset', 'dispose'] as const) {
    test(`standalone terrain drains old writes and only resumes active requests after a budget change (${stop})`, async t => {
        const events: string[] = [];
        const drained = deferred<boolean>(), closed = deferred<void>();
        const tile = deferred<Awaited<ReturnType<Reader['load']>>>();
        const loading = deferred<void>();
        t.mock.method(terrainCache, 'create', ({ limitMb }: { limitMb: number }): Reader => {
            events.push(`create ${limitMb}`);
            return {
                load: async () => {
                    events.push(`load ${limitMb}`);
                    if (limitMb === 512) { loading.resolve(); return tile.promise; }
                    return { data: new ArrayBuffer(2) };
                },
                flush: async () => { events.push(`flush ${limitMb}`); return true; },
                close: async () => {
                    events.push(`close ${limitMb}`);
                    if (limitMb === 512) {
                        tile.reject(new DOMException('Retired', 'AbortError'));
                        return drained.promise;
                    }
                    if (limitMb === 64) closed.resolve();
                    return true;
                },
            };
        });
        let request!: Reader['load'];
        const maplibre = {
            addProtocol(_name: string, handler: typeof request) { request = handler; },
            removeProtocol() {},
        };
        const map = {
            on() {}, off() {}, getContainer: () => ({ ownerDocument: new EventTarget() }),
            addSource() {}, setTerrain() {}, getTerrain() {}, getSource() {}, jumpTo() {}, setMaxPitch() {},
            dragRotate: { disable() {} }, touchZoomRotate: { disableRotation() {} },
            touchPitch: { disable() {} }, keyboard: { disableRotation() {} },
        };
        const terrain = createPeakTerrain(map as unknown as Parameters<typeof createPeakTerrain>[0],
            maplibre as unknown as Parameters<typeof createPeakTerrain>[1], () => {}, 0);
        t.after(() => terrain.dispose());
        terrain.setCacheLimit(128);
        assert.equal(events.length, 0, 'flat startup must not initialize terrain storage');
        terrain.toggle(512);
        terrain.setCacheLimit(512);
        const owner = new AbortController();
        const pending = request({ url: 'bpb-dem://1/1/0.webp' }, owner);
        await loading.promise;
        terrain.setCacheLimit(0);
        terrain.setCacheLimit(64);
        if (stop === 'dispose') terrain.dispose();
        if (stop === 'abort') owner.abort();
        if (stop === 'reset') terrain.reset();
        assert.deepEqual(events.filter(event => !event.startsWith('create')), ['load 512', 'close 512']);
        drained.resolve(true);
        if (stop === 'none') assert.equal((await pending).data.byteLength, 2);
        else await assert.rejects(pending, { name: 'AbortError' });
        terrain.dispose();
        await closed.promise;
        assert.deepEqual(events.filter(event => !event.startsWith('create')), [
            'load 512', 'close 512', 'flush 0', 'close 0', 'flush 64',
            ...(stop === 'none' ? ['load 64'] : []), 'close 64',
        ]);
    });
}
