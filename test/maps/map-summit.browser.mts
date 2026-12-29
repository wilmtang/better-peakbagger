// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which mountain a Peakbagger map is about, against the masked page captures.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixtureDom } from '../helpers/fixture-dom.mts';
import { createMapSummit } from '../../src/maps/map-summit.ts';

const ORIGIN = 'https://www.peakbagger.com', rainier = { latitude: 46.851731, longitude: -121.760395 };
const html = (name: string) => readFile(new URL(`../fixtures/pages/${name}.html`, import.meta.url), 'utf8');

async function mount(path: string, own: string, replies: Record<string, string> = {}, edit = (text: string) => text) {
    const href = ORIGIN + path, requests: string[] = [], signals: AbortSignal[] = [];
    let settle = () => {}, changes = 0;
    const summit = createMapSummit({ document: fixtureDom(edit(await html(own)), { url: href }).window.document as Document, href, onChange() { changes++; settle(); },
        fetchImpl: (async (url: string, { signal, referrerPolicy }: RequestInit) => {
            const native = url.replace(ORIGIN, ''); requests.push(native); signals.push(signal!); assert.equal(referrerPolicy, 'no-referrer');
            return replies[native] ? new Response(await html(replies[native]), { headers: { 'content-type': 'text/html' } }) : new Response('', { status: 503 });
        }) as typeof fetch });
    return { summit, requests, signals, replies, changes: () => changes, async load() {
        const done = new Promise<void>(resolve => { settle = resolve; }); summit.update(true); assert.equal(summit.read(), 'loading'); await done; return summit.read();
    } };
}

test('a Peak page states its own summit without a request', async () => {
    const env = await mount('/Peak.aspx?pid=2296', 'peak-rainier');
    assert.deepEqual(env.summit.read(), rainier);
    env.summit.update(true); env.summit.update(false); assert.deepEqual(env.summit.read(), rainier); assert.deepEqual(env.requests, []);
});
test('an ascent and the Full Screen maps read the native peak page once, and only when wanted', async () => {
    const peak = '/peak.aspx?pid=2296', ascent = '/climber/ascent.aspx?aid=7654321';
    for (const [path, own, expected] of [
        [ascent, 'climber-ascent', [peak]],
        ['/map/BigMap.aspx?t=P&d=2296&cy=10&cx=10', 'climber-home', [peak]],
        ['/map/MasterMap.aspx?t=G&d=2296&gt=rc', 'climber-home', [peak]],
        ['/map/BigMap.aspx?t=A&d=7654321', 'climber-home', [ascent, peak]],
    ] as const) {
        const env = await mount(path, own, { [peak]: 'peak-rainier', [ascent]: 'climber-ascent' });
        assert.equal(env.summit.read(), null); assert.deepEqual(env.requests, [], `${path} waits until the layer is on`);
        assert.deepEqual(await env.load(), rainier, path);
        env.summit.update(true); env.summit.update(false); env.summit.update(true);
        assert.deepEqual(env.summit.read(), rainier); assert.deepEqual(env.requests, expected, path); assert.equal(env.changes(), 1);
    }
});
test('an ascent without a complete date still names its mountain', async () => {
    for (const date of ['2005', 'July 2005', 'Unknown', '']) {
        const env = await mount('/climber/ascent.aspx?aid=7654321', 'climber-ascent', { '/peak.aspx?pid=2296': 'peak-rainier' }, text => {
            assert.ok(text.includes('Sunday, July 12, 2026')); return text.replace('Sunday, July 12, 2026', date);
        });
        assert.deepEqual(await env.load(), rainier, date);
    }
    const mixed = await mount('/climber/ascent.aspx?aid=7654321', 'climber-ascent', {}, text => text.replace('</h1>', '<a href="/peak.aspx?pid=999">Other</a></h1>'));
    assert.equal(await mixed.load(), null, 'two named peaks are no summit'); assert.deepEqual(mixed.requests, []);
});
test('a map that names no single peak, or the wrong page, has no summit', async () => {
    for (const path of ['/map/BigMap.aspx?t=L&d=2296', '/map/BigMap.aspx?t=P', '/map/BigMap.aspx?t=A&d=-5', '/list.aspx?lid=5']) {
        const env = await mount(path, 'climber-home'); assert.equal(await env.load(), null, path); assert.deepEqual(env.requests, [], path);
    }
    const wrong = await mount('/climber/ascent.aspx?aid=7654321', 'climber-ascent', { '/peak.aspx?pid=2296': 'peak-garibaldi' });
    assert.equal(await wrong.load(), null, 'another mountain’s page is not this summit');
});
test('a failed read rates the map center until the layer is turned on again', async () => {
    const env = await mount('/map/BigMap.aspx?t=P&d=2296', 'climber-home');
    assert.equal(await env.load(), null); env.summit.update(true); assert.equal(env.requests.length, 1, 'moving the map does not ask again');
    env.replies['/peak.aspx?pid=2296'] = 'peak-rainier'; env.summit.update(false);
    assert.deepEqual(await env.load(), rainier); assert.equal(env.requests.length, 2);
});
test('turning the layer off cancels a read, and nothing late arrives', async () => {
    const env = await mount('/map/BigMap.aspx?t=P&d=2296', 'climber-home', { '/peak.aspx?pid=2296': 'peak-rainier' });
    env.summit.update(true); await Promise.resolve(); await Promise.resolve(); env.summit.update(false);
    assert.equal(env.signals[0].aborted, true); await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(env.summit.read(), null); assert.equal(env.changes(), 0);
});
