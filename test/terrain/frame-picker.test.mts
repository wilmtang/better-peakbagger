// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import { basemapChoices } from '../../src/terrain/frame-picker.ts';

test('3D picker choices keep drape indexes, then vector IDs, then terrain only', () => {
    const choices = basemapChoices([{ name: 'CalTopo' }, { name: '' }, { name: 'Satellite (EOX, cloud-free)' }],
        [{ id: 'maptoolkit', name: 'Maptoolkit Hiking (BPB experiment)' }], id => id === 'maptoolkit');
    assert.deepEqual(choices, [
        { id: '0', label: 'CalTopo', disabled: false },
        { id: '1', label: 'Map 2', disabled: false },
        { id: '2', label: 'Satellite (EOX, cloud-free)', disabled: false },
        { id: 'maptoolkit', label: 'Maptoolkit Hiking (BPB experiment)', disabled: true },
        { id: 'terrain', label: 'Terrain only' },
    ]);
});
