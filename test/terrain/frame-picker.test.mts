// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import { basemapChoices } from '../../src/terrain/frame-picker.ts';

test('3D picker choices keep drape indexes, then the extension\'s own choices', () => {
    const choices = basemapChoices([{ name: 'CalTopo' }, { name: '' }, { name: 'OpenTopoMap' }],
        [{ id: 'maptoolkit', name: 'Maptoolkit Hiking' }], id => id === 'maptoolkit');
    assert.deepEqual(choices, [
        { id: '0', label: 'CalTopo', disabled: false },
        { id: '1', label: 'Map 2', disabled: false },
        { id: '2', label: 'OpenTopoMap', disabled: false },
        { id: 'maptoolkit', label: 'Maptoolkit Hiking', disabled: true, added: true },
        { id: 'terrain', label: 'Terrain only', added: true },
    ]);
});
