// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://options.better-peakbagger.test
//
// The custom-list product bound is intentionally above ordinary fixture size.
// Keep its full DOM/render and explicit GitHub serialization cost in the scale
// gate rather than making every default test create 1,500 settings rows.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixtureDom, evalBundle } from '../../helpers/fixture-dom.mts';
import { makeChromeStub } from '../../helpers/chrome-stub.mts';
import { waitFor, type LoadedPage, type PageWindow } from '../../helpers/fixture-page.mts';
import type { StubMessage } from '../../helpers/page-types.mts';
import { favoriteClimbers as F } from '../../../src/favorites/favorite-climbers.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FAVORITES_KEY = 'bpbFavoriteClimbers';
const LIMIT = F.LIMIT;
const entries = Array.from({ length: LIMIT }, (_, index) => ({
    cid: 100000 + index,
    name: index === 1498
        ? 'Scale Alpine Climber 1499'
        : `Scale Climber ${String(index + 1).padStart(4, '0')}`,
    addedAt: index,
    source: index % 2 ? 'buddy' : 'manual',
}));
const favorites = { schemaVersion: F.SCHEMA_VERSION, entries };

test('the full 1,500-entry custom list serializes completely for worker backup', () => {
    const payload = F.buildBackupPayload(favorites, { exportedAt: '2026-07-22T00:00:00.000Z' });
    const exported = JSON.parse(F.serializeBackup(payload));

    assert.equal(exported.entries.length, LIMIT);
    assert.deepEqual(exported.entries[0], entries[0]);
    assert.deepEqual(exported.entries.at(-1), entries.at(-1));
});

test('the favorites page renders the full 1,500-entry custom list; Settings backs it up', async () => {
    assert.equal(LIMIT, 1500);
    // The list workspace and its GitHub backup are separate pages now, so the
    // scale gate exercises each on the page that actually ships it. One chrome
    // stub backs both so the 1,500-entry store and the backup round trip stay
    // consistent across them.
    const favoritesHtml = await readFile(path.join(root, 'options', 'favorites.html'), 'utf8');
    const favoritesFixture = await FixtureDom.open(favoritesHtml, {
        url: 'https://options.better-peakbagger.test/options/favorites.html',
    });
    const chrome = makeChromeStub({ bpbSettings: { favoritesSource: 'custom' } }, {
        [FAVORITES_KEY]: favorites,
    });
    let backupMessage: StubMessage | null = null;
    chrome.permissions = {
        request: async () => true,
        contains: async () => true,
        remove: async () => true,
    };
    chrome.runtime.sendMessage = (message: StubMessage, callback?: (response: unknown) => void) => {
        let response: unknown = {};
        if (message.type === 'GITHUB_AUTH_STATUS') {
            response = {
                enabled: true,
                connected: true,
                hasToken: true,
                repo: { owner: 'scale', name: 'backup', fullName: 'scale/backup' },
            };
        } else if (message.type === 'GITHUB_CLIMBER_LISTS') {
            // The stub receives the Settings iframe's object directly. A worker
            // receives its own copy with the receiving realm's prototypes.
            if (message.list === 'favorites' && message.action === 'backup') backupMessage = structuredClone(message);
            const backedUp = Boolean(backupMessage) && message.list === 'favorites';
            response = message.list
                ? { ok: true, count: message.list === 'favorites' ? LIMIT : 0, state: {
                    enabled: false, phase: backedUp ? 'backed-up' : 'local', lastBackup: backedUp ? 1 : null,
                } } : { ok: true, favorites: false, ignored: false };
        }
        if (typeof callback === 'function') Promise.resolve().then(() => callback(response));
        return Promise.resolve(response);
    };
    // Like the options helpers: the page realm sees the stub as its chrome.
    const page = (fixture: FixtureDom): LoadedPage => {
        const window = fixture.window as unknown as PageWindow;
        (window as { chrome?: unknown }).chrome = chrome;
        Object.defineProperty(window, 'caches', { configurable: true, value: { keys: async () => [] } });
        return { window, chrome, serialize: () => fixture.serialize() };
    };
    const dom = page(favoritesFixture);

    await evalBundle(dom.window, 'options/options-head.js');
    await evalBundle(dom.window, 'options/favorites-page.js');
    await waitFor(dom, () => dom.window.document.querySelectorAll('.favorite-item').length === LIMIT, 10000);

    const rows = dom.window.document.querySelectorAll('.favorite-item');
    assert.equal(rows[0].dataset.cid, '101499', 'newest sort renders the last stored entry first');
    assert.equal(rows[LIMIT - 1].dataset.cid, '100000');
    assert.match(dom.window.document.getElementById('favorites-add-form').textContent, /1,500 climbers/);
    assert.equal(dom.window.document.getElementById('favorites-count').textContent, '1,500 favorites');
    const sourceCount = (source: string) => dom.window.document.querySelector(
        `[data-favorites-source-filter="${source}"] [data-favorites-source-count]`
    ).textContent;
    assert.deepEqual(['all', 'buddy', 'manual'].map(sourceCount), ['1,500', '750', '750']);
    dom.window.document.querySelector('[data-favorites-source-filter="buddy"]').click();
    assert.equal(dom.window.document.querySelectorAll('.favorite-item').length, 750);
    assert.equal(dom.window.document.getElementById('favorites-count').textContent, '750 of 1,500 favorites');
    dom.window.document.querySelector('[data-favorites-source-filter="all"]').click();
    assert.equal(dom.window.document.querySelectorAll('.favorite-item').length, LIMIT);

    const search = dom.window.document.getElementById('favorites-search');
    search.value = 'alpin clmber 1499';
    search.dispatchEvent(new dom.window.Event('input'));
    assert.equal(dom.window.document.querySelectorAll('.favorite-item').length, 1);
    assert.equal(dom.window.document.querySelector('.favorite-name').textContent, 'Scale Alpine Climber 1499');
    assert.equal(dom.window.document.getElementById('favorites-count').textContent, '1 of 1,500 favorites');
    search.value = '';
    search.dispatchEvent(new dom.window.Event('input'));
    assert.equal(dom.window.document.querySelectorAll('.favorite-item').length, LIMIT);

    // The GitHub backup for that list lives on the Settings page. Mount it on
    // the same 1,500-entry store and confirm the page hands serialization to the
    // worker rather than shipping the list itself.
    const optionsHtml = await readFile(path.join(root, 'options', 'options.html'), 'utf8');
    const optionsDom = page(await FixtureDom.open(optionsHtml, {
        url: 'https://options.better-peakbagger.test/options/options.html#github-favorites-backup',
    }));
    await evalBundle(optionsDom.window, 'options/options-head.js');
    await evalBundle(optionsDom.window, 'options/options.js');

    await waitFor(optionsDom, () => !optionsDom.window.document.getElementById('favorites-backup').disabled);
    optionsDom.window.document.getElementById('favorites-backup').click();
    await waitFor(optionsDom, () => backupMessage != null);
    assert.deepEqual(backupMessage, { type: 'GITHUB_CLIMBER_LISTS', list: 'favorites', action: 'backup' },
        'the Settings page must leave serialization in the extension worker');
    await waitFor(optionsDom, () => /backed up/i.test(
        optionsDom.window.document.getElementById('favorites-github-status').textContent
    ));
});
