// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { watchPageReturn } from '../../src/ui/page-return.ts';

function page(t: TestContext) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
    const state = { hidden: false, focused: true, returns: 0 };
    const doc = Object.assign(new EventTarget(), { hasFocus: () => state.focused });
    Object.defineProperty(doc, 'hidden', { get: () => state.hidden });
    const win = Object.assign(new EventTarget(), { document: doc,
        setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (id: NodeJS.Timeout) => clearTimeout(id) });
    const watch = watchPageReturn(win as unknown as Window, () => { state.returns++; }, 4000);
    const focus = (focused: boolean) => { state.focused = focused; win.dispatchEvent(new Event(focused ? 'focus' : 'blur')); t.mock.timers.tick(1); };
    const show = (visible: boolean) => { state.hidden = !visible; doc.dispatchEvent(new Event('visibilitychange')); };
    return { state, watch, focus, show, win };
}

test('coming back from another tab or window is a return, and moving into a frame is not', t => {
    const env = page(t);
    env.win.dispatchEvent(new Event('blur')); t.mock.timers.tick(1); env.focus(true);
    assert.equal(env.state.returns, 0, 'focus went into a frame of this page');
    env.focus(false); assert.equal(env.state.returns, 0); env.focus(true); assert.equal(env.state.returns, 1);
    t.mock.timers.tick(5000); env.show(false); env.show(true); assert.equal(env.state.returns, 2);
    t.mock.timers.tick(60000); assert.equal(env.state.returns, 2, 'nothing repeats by itself');
});

test('a window uncovered before the user is back in it still reports the real return', t => {
    const env = page(t);
    env.focus(false); env.show(false); env.show(true); assert.equal(env.state.returns, 1);
    t.mock.timers.tick(10000); env.focus(true); assert.equal(env.state.returns, 2);
});

test('quick returns are answered once more when the gap ends, unless the user left again', t => {
    const env = page(t), flip = () => { env.show(false); env.show(true); };
    flip(); t.mock.timers.tick(1000); flip(); flip(); assert.equal(env.state.returns, 1);
    t.mock.timers.tick(2999); assert.equal(env.state.returns, 1); t.mock.timers.tick(1); assert.equal(env.state.returns, 2);
    t.mock.timers.tick(1000); flip(); env.show(false); t.mock.timers.tick(10000); assert.equal(env.state.returns, 2);
    env.show(true); assert.equal(env.state.returns, 3);
});

test('dispose drops both timers and every listener', t => {
    const env = page(t);
    env.show(false); env.show(true); env.show(false); env.show(true); env.watch.dispose();
    t.mock.timers.tick(10000); env.focus(false); env.focus(true); env.show(false); env.show(true);
    assert.equal(env.state.returns, 1);
});
