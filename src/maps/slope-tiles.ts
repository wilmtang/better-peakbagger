// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { borderedHeights, copyPatch, shadeRows, slopeField, slopePatches, type Patch, type SlopeSource, type SlopeField } from './slope-grid.ts';
import type { OverlayTile } from './map-overlay-providers.ts';
import type { createOverlayQueue } from './map-overlay-tiles.ts';
import { readSlopeImage } from './slope-image.ts';
import { retryTransient } from '../net/retry-transient.ts';
import { requestDeadline } from '../net/request-deadline.ts';
import { readRetryAt } from '../net/rate-limit.ts';

type Pixels = Uint8ClampedArray;
type Acquire = ReturnType<typeof createOverlayQueue>;
type Compute = (tile: OverlayTile, heights: Float32Array, signal: AbortSignal) => Promise<SlopeField>;
interface Options {
    source: SlopeSource;
    acquire: Acquire;
    read?: (patch: Patch, signal: AbortSignal) => Promise<Pixels>;
    compute?: Compute;
    retryDelayMs?: number;
    cacheBytes?: number;
}
function deferred<T>() {
    let resolve!: (value: T) => void, reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return {promise, resolve, reject};
}
interface Input {
    patch: Patch;
    controller: AbortController;
    waiters: Set<symbol>;
    result: ReturnType<typeof deferred<Pixels>>;
    started: boolean;
}

const cancelled = () => new DOMException('Cancelled', 'AbortError');
const busy = (retryAt: number) => Object.assign(new Error('Service busy'), {code: 'rate-limit', retryAt});

// One renderer owns a single compute lane. Yield to the browser between
// slices even when many source tiles become ready in the same turn.
export const computeSlope: Compute = async (tile, heights, signal) => {
    const field = slopeField();
    let start = performance.now();
    for (let row = 0; row < 256; row += 4) {
        signal.throwIfAborted();
        shadeRows(tile, heights, field, row, row + 4);
        if (performance.now() - start >= 3 && row < 252) {
            await new Promise(resolve => setTimeout(resolve, 0));
            start = performance.now();
        }
    }
    return field;
};

// A separate owner per provider prevents cross-source reuse. The only
// persistent caching permitted here is the browser's ordinary HTTP cache.
export function createSlopeTiles({source, acquire, read = readSlopeImage, compute = computeSlope,
    retryDelayMs = 350, cacheBytes = 32 * 1024 * 1024}: Options) {
    const cache = new Map<string, Pixels>(), inputs = new Map<string, Input>();
    const failures = new Map<string, unknown>();
    const outputs = new Set<AbortController>();
    let used = 0, running = 0, retryAt = 0, disposed = false;
    const remember = (key: string, data: Pixels) => {
        if (data.byteLength > cacheBytes) return;
        while (used + data.byteLength > cacheBytes && cache.size) {
            const [oldest, evicted] = cache.entries().next().value!;
            cache.delete(oldest);
            used -= evicted.byteLength;
        }
        used += data.byteLength;
        cache.set(key, data);
    };
    const discard = (input: Input, reason: unknown) => {
        inputs.delete(input.patch.url);
        input.controller.abort();
        input.result.reject(reason);
    };
    const cooldown = (until: number) => {
        if (!readRetryAt(until) || until <= retryAt) return;
        retryAt = until;
        for (const input of inputs.values()) discard(input, busy(until));
    };
    const run = async (input: Input) => {
        const {signal} = input.controller, {url} = input.patch;
        try {
            const pixels = await retryTransient(async () => {
                const release = await acquire(signal, true);
                try {
                    signal.throwIfAborted();
                    return await read(input.patch, signal);
                } finally { release(); }
            }, {signal, delayMs: retryDelayMs});
            signal.throwIfAborted();
            remember(url, pixels);
            input.result.resolve(pixels);
        } catch (error) {
            const failure = error as {code?: string; retryAt?: number};
            if (failure?.code === 'rate-limit' && !disposed) cooldown(readRetryAt(failure.retryAt) ?? Date.now() + 300000);
            else if (!signal.aborted) {
                if (failures.size >= 256) failures.delete(failures.keys().next().value!);
                failures.set(url, error);
                input.result.reject(error);
            }
        } finally {
            if (inputs.get(url) === input) inputs.delete(url);
            running--;
            pump();
        }
    };
    function pump() {
        for (const input of inputs.values()) {
            if (running >= 4 || retryAt > Date.now() || disposed) return;
            if (input.started) continue;
            input.started = true;
            running++;
            void run(input);
        }
    }
    const join = (patch: Patch, token: symbol) => {
        const {url} = patch, cached = cache.get(url);
        if (cached) {
            cache.delete(url); cache.set(url, cached);
            return Promise.resolve(cached);
        }
        if (failures.has(url)) return Promise.reject(failures.get(url));
        let input = inputs.get(url);
        if (!input) {
            input = {patch, controller: new AbortController(), waiters: new Set(), started: false, result: deferred<Pixels>()};
            inputs.set(url, input);
        }
        input.waiters.add(token);
        return input.result.promise;
    };

    // Bound pinned dependencies, including resolved images still waiting for
    // the last corner. Beyond four outputs retain only live renderer demand.
    const waiting = new Set<() => void>();
    let active = 0, lane = Promise.resolve();
    let lastYield = performance.now();
    const draw = async (tile: OverlayTile, signal: AbortSignal) => {
        signal.throwIfAborted();
        if (disposed) throw cancelled();
        if (retryAt > Date.now()) throw busy(retryAt);
        const patches = slopePatches(source, tile);
        const token = Symbol(), owner = new AbortController();
        const stopped = deferred<never>();
        const slot = deferred<void>();
        let admitted = false;
        const enter = () => { waiting.delete(enter); active++; admitted = true; slot.resolve(); };
        const abort = () => owner.abort();
        const leave = () => {
            waiting.delete(enter);
            for (const patch of patches) {
                const input = inputs.get(patch.url);
                if (input?.waiters.delete(token) && !input.waiters.size) discard(input, cancelled());
            }
            stopped.reject(cancelled());
        };
        outputs.add(owner);
        signal.addEventListener('abort', abort, {once: true});
        owner.signal.addEventListener('abort', leave, {once: true});
        if (active < 4) enter(); else waiting.add(enter);
        try {
            await Promise.race([slot.promise, stopped.promise]);
            owner.signal.throwIfAborted();
            if (retryAt > Date.now()) throw busy(retryAt);
            const reads = patches.map(patch => join(patch, token));
            pump();
            const results = await Promise.race([Promise.allSettled(reads), stopped.promise]);
            const missing = results.flatMap((result, index) => result.status === 'rejected' ? [patches[index].url] : []);
            const task = lane.then(async () => {
                owner.signal.throwIfAborted();
                if (performance.now() - lastYield >= 3) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    lastYield = performance.now();
                    owner.signal.throwIfAborted();
                }
                const grid = borderedHeights();
                results.forEach((result, index) => {
                    if (result.status === 'fulfilled') copyPatch(grid, patches[index], result.value);
                });
                const deadline = requestDeadline.createRequestDeadline(8000);
                let field: SlopeField;
                try {
                    field = await deadline.run(Promise.race([compute(tile, grid, owner.signal), stopped.promise]));
                } finally {
                    deadline.clear();
                    if (deadline.expired) owner.abort();
                }
                owner.signal.throwIfAborted();
                return {field, missing, retryAt, partial: !!missing.length && field.angles.some(Number.isFinite)};
            });
            lane = task.then(() => {}, () => {});
            return await Promise.race([task, stopped.promise]);
        } finally {
            signal.removeEventListener('abort', abort);
            owner.signal.removeEventListener('abort', leave);
            outputs.delete(owner);
            if (admitted) { active--; waiting.values().next().value?.(); }
        }
    };
    return {
        draw, cooldown,
        get stats() { return {used, retryAt, active, waiting: waiting.size, running, inputs: inputs.size}; },
        retry() {
            if (disposed || retryAt > Date.now()) return false;
            failures.clear();
            return true;
        },
        dispose() {
            disposed = true;
            for (const owner of outputs) owner.abort();
            cache.clear(); failures.clear(); used = 0;
        },
    };
}
