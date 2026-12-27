// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import type { Browser } from 'playwright';
import { runInBrowsers } from '../../scripts/browser-pool.mts';
import { createResourceStack } from '../../scripts/resource-stack.mts';

const turn = () => new Promise<void>(resolve => { setImmediate(resolve); });

/** Runs the items in stand-in browsers and records what the pool did with them. */
const pool = (items: number[], jobs: number, work: (item: number, browser: Browser) => Promise<void>) => {
    const seen = { launched: 0, open: 0, running: 0, most: 0, started: [] as number[], finished: [] as number[], reported: [] as string[] };
    const resources = createResourceStack();
    const launch = async () => {
        let open = true;
        seen.launched++;
        seen.open++;
        return { async close() { if (open) { open = false; seen.open--; } } } as unknown as Browser;
    };
    const done = runInBrowsers({ items, nameOf: item => `item ${item}`, onFailure: (item, message) => seen.reported.push(`${item}: ${message}`), jobs, launch, label: 'stand-in', closeTimeoutMs: 1000, resources, async run(item, browser) {
        seen.started.push(item);
        seen.most = Math.max(seen.most, ++seen.running);
        try { await work(item, browser); } finally { seen.running--; }
        seen.finished.push(item);
    } });
    return { seen, resources, done };
};

test('every item runs once, in order, with no more at a time than asked and a browser for each', async () => {
    const used = new Map<Browser, number>();
    const { seen, resources, done } = pool([1, 2, 3, 4, 5, 6, 7], 3, async (_item, browser) => {
        assert.equal(used.get(browser) ?? 0, 0, 'two items never share a browser at once');
        used.set(browser, 1);
        await turn();
        used.set(browser, 0);
    });
    await done;
    assert.deepEqual(seen.started, [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual([...seen.finished].sort(), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(seen.most, 3);
    assert.equal(seen.open, 0, 'browsers close before the next engine starts');
    await resources.dispose();
    const few = pool([1], 3, turn);
    await few.done;
    assert.equal(few.seen.launched, 1, 'no browser starts without work');
});

test('a failure starts nothing further, lets running items finish and is thrown', async () => {
    const failure = new Error('broke');
    const { seen, resources, done } = pool([1, 2, 3, 4], 2, async item => {
        if (item === 2) throw failure;
        await turn();
    });
    await assert.rejects(done, (error: Error) => error.message === 'item 2 failed: broke' && error.cause === failure);
    assert.deepEqual(seen.started, [1, 2]);
    assert.deepEqual(seen.finished, [1]);
    await resources.dispose();
    assert.equal(seen.open, 0, 'cleanup closes the browsers a failed run left open');
});

test('failures that happen together are all reported', async () => {
    const { resources, done } = pool([1, 2], 2, async item => { await turn(); throw new Error(`broke ${item}`); });
    await assert.rejects(done, (error: AggregateError) => error.errors.length === 2 && /item 1 failed: broke 1\nitem 2 failed: broke 2/.test(error.message));
    await resources.dispose();
});

test('a failure is reported while another item is still running', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { seen, resources, done } = pool([1, 2], 2, async item => {
        if (item === 1) throw new Error('broke');
        await held;
    });
    const rejected = assert.rejects(done, /item 1 failed: broke/);
    await turn();
    assert.deepEqual(seen.reported, ['1: broke'], 'a hung neighbour cannot hide a known failure');
    release();
    await rejected;
    await resources.dispose();
});

test('a browser that cannot start fails the run', async () => {
    const resources = createResourceStack();
    await assert.rejects(runInBrowsers({ items: [1, 2], nameOf: String, onFailure: () => {}, jobs: 1, launch: async () => { throw new Error('no browser'); }, label: 'stand-in',
        closeTimeoutMs: 1000, resources, run: async () => {} }), /no browser/);
    await resources.dispose();
});
