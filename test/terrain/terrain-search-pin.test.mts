// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSearchPin } from '../../src/terrain/terrain-search-pin.ts';

test('the relay and frame accept only well-formed search pins', () => {
    assert.deepEqual(readSearchPin({ coordinates: [-121.76, 46.85], summit: [-121.7604, 46.8529], focus: true, padding: { top: 24, left: 288, bottom: 24, right: 24 } }),
        { coordinates: [-121.76, 46.85], summit: [-121.7604, 46.8529], focus: true, padding: { top: 24, left: 288, bottom: 24, right: 24 } });
    // A cleared pin never focuses.
    assert.deepEqual(readSearchPin({ coordinates: null, focus: true, padding: null }), { coordinates: null, summit: null, focus: false, padding: null });
    for (const bad of [null, 'pin', { coordinates: [46.85, -121.76, 3] }, { coordinates: [-121.76, 86] }, { coordinates: [181, 0] },
        { coordinates: ['-121', 46] }, { coordinates: [-121.76, 46.85], summit: [0] }, { coordinates: [-121.76, 46.85], padding: { top: -1, left: 0, bottom: 0, right: 0 } },
        { coordinates: [-121.76, 46.85], padding: { top: 0, left: 0, bottom: 0 } }, { coordinates: [-121.76, 46.85], padding: { top: 5000, left: 0, bottom: 0, right: 0 } }]) {
        assert.equal(readSearchPin(bad), undefined, JSON.stringify(bad));
    }
    assert.equal(readSearchPin({ coordinates: [-121.76, 46.85], focus: 'yes' })!.focus, false);
});
