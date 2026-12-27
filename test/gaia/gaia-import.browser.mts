/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://www.gaiagps.com
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FixtureDom } from '../helpers/fixture-dom.mts';
import { useScheduledClock } from '../helpers/fixture-page.mts';
import { GAIA_MAP_URL, prepareGaiaImport, type GaiaImportResult } from '../../src/gaia/gaia-import.ts';

for (const change of ['none', 'navigate', 'other import'] as const) {
    test(`Gaia rechecks its map before supplying the GPX (${change})`, async () => {
        const win = new FixtureDom('<button aria-label="Import Data">Import</button>', { url: GAIA_MAP_URL }).window;
        useScheduledClock(win);
        try {
            let handoffs = 0;
            const input = win.document.createElement('input');
            input.type = 'file';
            input.placeholder = 'Drag and drop to import files';
            input.accept = '.gpx';
            input.oninput = () => {
                handoffs++;
                win.document.body.insertAdjacentHTML('beforeend', '<button>Save 1 item</button>');
            };
            win.document.querySelector('button').onclick = () => {
                if (change === 'navigate') win.history.replaceState(null, '', '/login/');
                if (change === 'other import') win.__bpbGaiaImportStarted = true;
                win.document.body.append(input);
            };
            const args = JSON.stringify({ gpx: '<gpx/>', filename: 'peakbagger-42.gpx', timeoutMs: 150 });
            const result: GaiaImportResult = await win.eval(`(${prepareGaiaImport.toString()})(${args})`);
            assert.equal(handoffs, change === 'none' ? 1 : 0);
            assert.equal(input.files?.length, handoffs);
            assert.equal(result.supplied, change === 'none');
            assert.equal(result.code, change === 'none' ? 'prepared' : change === 'navigate' ? 'wrong-page' : 'already-started');
        } finally { win.close(); }
    });
}
