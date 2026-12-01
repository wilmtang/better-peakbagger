// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import { createFrameProtocol } from '../../src/terrain/frame-protocol.ts';

const protocol = (origin: string | null = 'https://www.peakbagger.com') => createFrameProtocol({
    parentOrigin: () => origin,
    peaks: { maxCount: 3, states: { climbed: {}, unknown: {} }, fallbackState: 'unknown' },
});

test('remote tile URLs must be public HTTPS templates with exactly z, x and y', () => {
    const { validateRemoteUrl } = protocol();
    assert.equal(validateRemoteUrl('https://tiles.example.com/{z}/{x}/{y}.png', true), 'https://tiles.example.com/{z}/{x}/{y}.png');
    for (const bad of ['http://tiles.example.com/{z}/{x}/{y}.png', 'https://localhost/{z}/{x}/{y}', 'https://10.0.0.1/{z}/{x}/{y}',
        'https://tiles.local/{z}/{x}/{y}', 'https://user:pw@tiles.example.com/{z}/{x}/{y}', 'https://tiles.example.com/{z}/{x}/{y}#x',
        'https://tiles.example.com/{z}/{x}', 'https://tiles.example.com/{z}/{x}/{y}/{s}', 'https://tiles.example.com:8443/{z}/{x}/{y}',
        'javascript:alert(1)', 'https://tiles.example.com/\n{z}/{x}/{y}']) {
        assert.equal(validateRemoteUrl(bad, true), null, bad);
    }
});

test('basemaps, focus, routes and peaks are rebuilt from bounded fields', () => {
    const { validateBasemap, validateFocus, validateRoute, validatePeaks } = protocol();
    assert.deepEqual(validateBasemap({ name: ' Topo ', tiles: ['https://t.example.com/{z}/{x}/{y}.png'], minzoom: 30, thriftyLod: 'yes' }), {
        name: 'Topo', tiles: ['https://t.example.com/{z}/{x}/{y}.png'], tileSize: 256, minzoom: 0, maxzoom: 19, scheme: 'xyz', thriftyLod: false, attribution: '' });
    assert.equal(validateBasemap({ name: 'x'.repeat(81), tiles: ['https://t.example.com/{z}/{x}/{y}.png'] }), null);
    assert.deepEqual(validateFocus([46.85, -121.76], 40), { center: [-121.76, 46.85], zoom: 13 });
    assert.equal(validateFocus([95, 0], 10), null);
    const route = validateRoute([[[46.8, -121.7], [46.81, -121.71]]], ['#ff0000'], [{ id: 5, label: 'Trip' }], [0]);
    assert.equal(route!.geojson.features[0]!.properties.ascentId, 5);
    assert.equal(validateRoute([[[46.8, -170], [46.81, 20]]], [], [], []), null, 'a route spanning the antimeridian is refused');
    assert.equal(validatePeaks([{ id: 1, name: 'A', lat: 1, lon: 1, state: 'climbed' }, { id: 2, name: 'B', lat: 1, lon: 1, state: 'odd' }])![1]!.properties.state, 'unknown');
    assert.equal(validatePeaks([{ id: 0, name: 'A', lat: 1, lon: 1 }]), null);
    assert.equal(validatePeaks(Array.from({ length: 4 }, (_, i) => ({ id: i + 1, name: 'P', lat: 1, lon: 1 }))), null, 'over the cap drops the batch');
});

test('same-origin Peakbagger paths are resolved against the parent origin', () => {
    assert.equal(protocol().validateRemoteUrl('/tiles/a.png'), 'https://www.peakbagger.com/tiles/a.png');
    assert.equal(protocol(null).validateRemoteUrl('/tiles/a.png'), null);
});
