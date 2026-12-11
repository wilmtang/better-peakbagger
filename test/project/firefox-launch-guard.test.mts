// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { assertFirefoxLaunchAllowed } from '../../scripts/browser-launch-guard.mts';

test('Firefox preflight refuses a macOS sandbox with or without the Codex marker', () => {
    const unexpectedProbe = () => { throw new Error('sandbox probe should not run'); };
    assert.throws(() => assertFirefoxLaunchAllowed({
        platform: 'darwin', environment: { CODEX_SANDBOX: 'seatbelt' }, canRunMacOSLogHelp: unexpectedProbe,
    }), { code: 'BPB_FIREFOX_SANDBOX' });
    assert.throws(() => assertFirefoxLaunchAllowed({
        platform: 'darwin', environment: {}, canRunMacOSLogHelp: () => false,
    }), (error: Error & { code?: string }) => error.code === 'BPB_FIREFOX_SANDBOX' && /No browser was launched/.test(error.message));
    assert.doesNotThrow(() => assertFirefoxLaunchAllowed({
        platform: 'darwin', environment: {}, canRunMacOSLogHelp: () => true,
    }));
    for (const platform of ['linux', 'win32']) {
        assert.doesNotThrow(() => assertFirefoxLaunchAllowed({ platform, canRunMacOSLogHelp: unexpectedProbe }));
    }
});

test('direct Playwright and Selenium Firefox verifiers run the preflight before launching', async () => {
    const directory = new URL('../../scripts/', import.meta.url);
    const playwrightLaunch = /\b(?:firefox|engine|browserType|type)\.launch(?:PersistentContext)?\(/g;
    const seleniumLaunch = /\bnew Builder\(\)\s*\.forBrowser\('firefox'\)/g;
    let playwright = 0;
    let selenium = 0;
    for (const name of await readdir(directory)) {
        if (!name.endsWith('.mts')) continue;
        const source = await readFile(new URL(name, directory), 'utf8');
        const playwrightSites = [...source.matchAll(playwrightLaunch)];
        const seleniumSites = [...source.matchAll(seleniumLaunch)];
        playwright += playwrightSites.length;
        selenium += seleniumSites.length;
        for (const site of [...playwrightSites, ...seleniumSites]) {
            assert.match(source.slice(Math.max(0, site.index - 560), site.index), /assertFirefoxLaunchAllowed\(\);/,
                `${name} must check before launching Firefox`);
        }
    }
    assert.ok(playwright >= 15, `expected the Playwright launch sites, found ${playwright}`);
    assert.ok(selenium >= 14, `expected the Selenium launch sites, found ${selenium}`);
});
