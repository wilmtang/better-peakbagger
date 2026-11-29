// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeZoomFollow, NATIVE_ZOOM_FOLLOW_MS } from '../../src/terrain/native-zoom-follow.ts';

// A manual frame clock: each tick advances time by one 16ms frame and runs the
// callbacks that were pending at its start.
const frameClock = () => {
    let now = 0, next = 1;
    const callbacks = new Map<number, () => void>();
    const win = {
        performance: { now: () => now },
        requestAnimationFrame: (callback: () => void) => { callbacks.set(next, callback); return next++; },
        cancelAnimationFrame: (id: number) => { callbacks.delete(id); },
    };
    const tick = (count = 1) => {
        for (let i = 0; i < count; i++) {
            now += 16;
            const due = [...callbacks.values()];
            callbacks.clear();
            due.forEach(callback => callback());
        }
    };
    return { win: win as unknown as Window, tick, pending: () => callbacks.size, advance: (ms: number) => { now += ms; } };
};

type Doc = { readyState: DocumentReadyState; URL: string };
const frameWith = (doc: Doc | null) => ({ get contentDocument() { return doc; } }) as unknown as HTMLIFrameElement;

const setup = (doc: Doc | null) => {
    const clock = frameClock();
    let control: number | null = null, found = 0;
    const state = { doc };
    const follower = createNativeZoomFollow({
        measure: () => control, frame: () => frameWith(state.doc), onFound: () => { found++; }, win: clock.win as never,
    });
    return { clock, follower, state, found: () => found, showControl: () => { control = 108; } };
};

test('follows a loading frame until its native zoom control appears', () => {
    const { clock, follower, found, showControl } = setup({ readyState: 'loading', URL: 'https://www.peakbagger.com/map/MasterMap.aspx' });
    follower.follow();
    clock.tick(5);
    assert.equal(found(), 0);
    assert.equal(follower.active, true);
    showControl();
    clock.tick();
    assert.equal(found(), 1);
    assert.equal(follower.active, false);
    assert.equal(clock.pending(), 0);
});

test('keeps following the complete about:blank placeholder of a reloading frame', () => {
    const { clock, follower, found, showControl } = setup({ readyState: 'complete', URL: 'about:blank' });
    follower.follow();
    clock.tick(5);
    assert.equal(follower.active, true, 'the placeholder is not a loaded native page');
    showControl();
    clock.tick();
    assert.equal(found(), 1);
});

test('stops for a loaded page without a control, a cross-origin frame, or no frame', () => {
    const loaded = frameWith({ readyState: 'complete', URL: 'https://www.peakbagger.com/map/MasterMap.aspx' });
    const throwing = { get contentDocument(): Document { throw new Error('SecurityError'); } } as unknown as HTMLIFrameElement;
    for (const [label, current] of [['loaded', loaded], ['null document', frameWith(null)], ['throwing access', throwing], ['no frame', null]] as const) {
        const clock = frameClock();
        let found = 0;
        const follower = createNativeZoomFollow({ measure: () => null, frame: () => current, onFound: () => { found++; }, win: clock.win as never });
        follower.follow();
        clock.tick();
        assert.equal(follower.active, false, label);
        assert.equal(found, 0, label);
    }
});

test('gives up at the deadline and restarts with a fresh deadline', () => {
    const { clock, follower, found, showControl } = setup({ readyState: 'loading', URL: 'about:blank' });
    follower.follow();
    clock.tick();
    clock.advance(NATIVE_ZOOM_FOLLOW_MS);
    clock.tick();
    assert.equal(follower.active, false, 'a page that never builds the control stops being polled');
    follower.follow();
    clock.tick(3);
    assert.equal(follower.active, true, 'a later re-measure starts a new bounded follow');
    showControl();
    clock.tick();
    assert.equal(found(), 1);
});

test('stop cancels the pending frame and follow never runs two loops', () => {
    const { clock, follower, found, showControl } = setup({ readyState: 'loading', URL: 'about:blank' });
    follower.follow();
    follower.follow();
    assert.equal(clock.pending(), 1);
    follower.stop();
    assert.equal(follower.active, false);
    assert.equal(clock.pending(), 0);
    showControl();
    clock.tick(3);
    assert.equal(found(), 0, 'a stopped follow never repositions after suspend or dispose');
});
