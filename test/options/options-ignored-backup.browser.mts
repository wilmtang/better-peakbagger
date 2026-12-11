// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://options.better-peakbagger.test
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadOptions, el, registerCleanup } from '../helpers/options-page.mts';
import { waitFor, accelerateTimeout } from '../helpers/fixture-page.mts';
import { climberListsPage } from '../helpers/climber-lists-page.mts';
import { harness, entry, syncState } from '../helpers/ignored-sync-harness.mts';
import type { PageChrome } from '../helpers/chrome-stub.mts';
import type { StubMessage } from '../helpers/page-types.mts';
import { createGithubRoutes, type CreateGithubRoutesOptions } from '../../src/background/github-routes.ts';
import * as I from '../../src/favorites/ignored-climbers.ts';
registerCleanup();
test('fresh connected settings keep both climber transfers off until opted in', async () => {
    const h = harness({ syncEnabled: null });
    const prepareChrome = (chrome: PageChrome) => {
        const lists = climberListsPage(h);
        h.storage.get = chrome.storage.local.get; h.storage.set = chrome.storage.local.set;
        chrome.permissions = { contains: async () => true };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type === 'GITHUB_AUTH_STATUS') return { connected: true, repo: { owner: 'me', name: 'backup' } };
            if (message.type === 'GITHUB_CLIMBER_LISTS') return lists.send(message);
            return { ok: true };
        };
    };
    const dom = await loadOptions({}, { local: h.values, prepareChrome });
    await waitFor(dom, () => !el(dom, 'climber-lists-sync-enable').disabled);
    assert.equal(el(dom, 'climber-lists-sync-enable').checked, false);
    el(dom, 'climber-lists-sync-enable').click();
    await waitFor(dom, () => el(dom, 'climber-lists-sync-enable').checked && !el(dom, 'climber-lists-sync').hasAttribute('aria-busy'));
    el(dom, 'climber-lists-sync-enable').click();
    await waitFor(dom, () => !el(dom, 'climber-lists-sync-enable').checked && !el(dom, 'climber-lists-sync').hasAttribute('aria-busy'));
    const reloaded = await loadOptions({}, { local: dom.chrome._localStore, prepareChrome });
    await waitFor(reloaded, () => !el(reloaded, 'climber-lists-sync-enable').disabled);
    assert.equal(el(reloaded, 'climber-lists-sync-enable').checked, false);
});
test('backup preview describes both sides, restore uses replacement counts and guarded Undo', async () => {
    const h = harness({ remote: [entry(2)] });
    const dom = await loadOptions({ enableGithubBackup: true }, { local: h.values, prepareChrome: (chrome: PageChrome) => {
        const lists = climberListsPage(h);
        h.storage.get = chrome.storage.local.get; h.storage.set = chrome.storage.local.set;
        chrome.permissions = { contains: async () => true };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type === 'GITHUB_AUTH_STATUS') return { connected: true, repo: { owner: 'me', name: 'backup' } };
            if (message.type === 'GITHUB_CLIMBER_LISTS') return lists.send(message);
            if (message.type === I.MUTATE_MESSAGE) return h.store.mutate(message.mutation);
            return { ok: true };
        };
    } });
    await waitFor(dom, () => !el(dom, 'ignored-backup').disabled);
    el(dom, 'ignored-backup').click(); await waitFor(dom, () => !el(dom, 'ignored-review').hidden);
    assert.equal(el(dom, 'ignored-review-mode').value, 'device');
    assert.equal(el(dom, 'ignored-review-mode').closest('label')!.hidden, false);
    assert.match(el(dom, 'ignored-review-impact').textContent, /1 added and 1 removed on GitHub/);
    el(dom, 'ignored-review-cancel').click(); await waitFor(dom, () => el(dom, 'ignored-review').hidden);
    el(dom, 'ignored-restore').click(); await waitFor(dom, () => !el(dom, 'ignored-review').hidden);
    assert.equal(el(dom, 'ignored-review-mode').closest('label')!.hidden, true,
        'restore hides the entire list-choice label instead of leaving an orphan Keep prompt');
    assert.equal(el(dom, 'ignored-review-confirm').textContent, 'Restore ignored climbers');
    assert.equal(el(dom, 'ignored-review-confirm').classList.contains('danger'), true);
    assert.match(el(dom, 'ignored-review-impact').textContent, /1 added and 1 removed on this device/);
    el(dom, 'ignored-review-confirm').click(); await waitFor(dom, () => !el(dom, 'ignored-restore-undo').hidden);
    assert.deepEqual((await h.store.read()).entries, [entry(2)]);
    el(dom, 'ignored-restore-undo').click(); await waitFor(dom, () => el(dom, 'ignored-restore-undo').hidden);
    assert.deepEqual((await h.store.read()).entries, [entry(1)]);
});
test('ignored GitHub routes accept only exact packaged settings and manager pages', async () => {
    const h = harness();
    // The routes hand this access only to the ignored-list engine, which
    // reads nothing beyond the harness's fake client.
    const routes = createGithubRoutes({ ext: { storage: { local: h.storage }, runtime: { id: 'own', getURL: (path: string) => `chrome-extension://own/${path}` } },
        ignoredStore: h.store, now: Date.now,
        resolveGithubAccess: h.engineOptions.getAccess as unknown as CreateGithubRoutesOptions['resolveGithubAccess'] });
    const ignoredList = async (action: string, url: string) =>
        await routes.handlers.GITHUB_IGNORED_LIST({ action }, { id: 'own', url }) as { ok?: boolean; error?: { code: string } };
    for (const url of ['https://www.peakbagger.com/climber/climber.aspx?cid=1', 'chrome-extension://other/options/options.html',
        'chrome-extension://own/options/options.html/extra', 'chrome-extension://own/photos/photos.html']) {
        assert.equal((await ignoredList('backup', url)).error?.code, 'forbidden');
    }
    assert.equal(routes.isExtensionOnly('GITHUB_IGNORED_LIST'), true);
    for (const url of ['chrome-extension://own/options/options.html#favorites', 'chrome-extension://own/options/favorites.html#ignored']) {
        assert.equal((await ignoredList('status', url)).ok, true);
    }
    assert.equal(h.writes, 0);
});

test('sync checkbox stays checked immediately and can be disabled during upload', async () => {
    const h = harness({ remote: [entry(2)] });
    const dom = await loadOptions({ enableGithubBackup: true }, { local: h.values, prepareChrome: (chrome: PageChrome) => {
        const lists = climberListsPage(h);
        h.storage.get = chrome.storage.local.get; h.storage.set = chrome.storage.local.set;
        chrome.permissions = { contains: async () => true };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type === 'GITHUB_AUTH_STATUS') return { connected: true, repo: { owner: 'me', name: 'backup' } };
            if (message.type === 'GITHUB_CLIMBER_LISTS') return lists.send(message);
            return { ok: true };
        };
    } });
    await waitFor(dom, () => !el(dom, 'climber-lists-sync-enable').disabled);
    el(dom, 'climber-lists-sync-enable').click();
    await waitFor(dom, () => el(dom, 'ignored-backup').textContent === 'Sync now');
    assert.equal(el(dom, 'climber-lists-sync-enable').checked, true);
    assert.equal(syncState(await h.engine.status()).enabled, true);
    assert.equal(el(dom, 'ignored-review').hidden, true);
    await h.engine.action({ action: 'sync' });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); h.commitHook = () => gate;
    el(dom, 'ignored-backup').click(); await waitFor(dom, () => dom.window.document.getElementById('ignored-github').getAttribute('aria-busy') === 'true');
    assert.equal(el(dom, 'climber-lists-sync-enable').disabled, false);
    el(dom, 'climber-lists-sync-enable').click();
    await waitFor(dom, () => !el(dom, 'climber-lists-sync-enable').checked);
    release(); await waitFor(dom, () => !dom.window.document.getElementById('ignored-github').hasAttribute('aria-busy'));
    assert.equal(syncState(await h.engine.status()).enabled, false);
    assert.deepEqual(new Set((await h.store.read()).entries.map(e => e.cid)), new Set([1,2]));
});
test('metadata conflicts expose both names and do not accept an undecided version', async () => {
    const h = harness({ remote: [entry(1, 'Remote name')] });
    const dom = await loadOptions({ enableGithubBackup: true }, { local: h.values, prepareChrome: (chrome: PageChrome) => {
        const lists = climberListsPage(h);
        h.storage.get = chrome.storage.local.get; h.storage.set = chrome.storage.local.set;
        chrome.permissions = { contains: async () => true };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type === 'GITHUB_AUTH_STATUS') return { connected: true };
            if (message.type === 'GITHUB_CLIMBER_LISTS') return lists.send(message);
            return { ok: true };
        };
    } });
    await waitFor(dom, () => !el(dom, 'climber-lists-sync-enable').disabled);
    el(dom, 'climber-lists-sync-enable').click(); await waitFor(dom, () => el(dom, 'climber-lists-sync-enable').checked);
    await h.engine.action({ action: 'sync' });
    await waitFor(dom, () => !el(dom, 'ignored-review').hidden);
    assert.match(el(dom, 'ignored-review-conflicts').textContent, /Device: Climber 1/);
    assert.match(el(dom, 'ignored-review-conflicts').textContent, /GitHub: Remote name/);
    el(dom, 'ignored-review-confirm').click(); await waitFor(dom, () => /Choose a version/.test(el(dom, 'ignored-review-impact').textContent));
    assert.equal(h.writes, 0); assert.equal((await h.store.read()).entries[0].name, 'Climber 1');
});

test('a backup with no Undo result clears an older restore Undo', async () => {
    const h = harness({ remote: [entry(2)] });
    const dom = await loadOptions({ enableGithubBackup: true }, { local: h.values, prepareChrome: (chrome: PageChrome) => {
        const lists = climberListsPage(h);
        h.storage.get = chrome.storage.local.get; h.storage.set = chrome.storage.local.set;
        chrome.permissions = { contains: async () => true };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type === 'GITHUB_AUTH_STATUS') return { connected: true, repo: { owner: 'me', name: 'backup' } };
            if (message.type === 'GITHUB_CLIMBER_LISTS') return lists.send(message);
            return { ok: true };
        };
    } });
    await waitFor(dom, () => !el(dom, 'ignored-restore').disabled);
    el(dom, 'ignored-restore').click(); await waitFor(dom, () => !el(dom, 'ignored-review').hidden);
    el(dom, 'ignored-review-confirm').click(); await waitFor(dom, () => !el(dom, 'ignored-restore-undo').hidden);
    await waitFor(dom, () => !el(dom, 'ignored-github').hasAttribute('aria-busy'));
    el(dom, 'ignored-backup').click();
    await waitFor(dom, () => /Backed up|backed up/.test(el(dom, 'ignored-github-status').textContent));
    assert.equal(el(dom, 'ignored-restore-undo').hidden, true);
});

const originalFavorite = { cid: 20, name: 'On this device', addedAt: 1, source: 'manual' };
const remoteFavorite = { cid: 30, name: 'A climbing buddy', addedAt: 2, source: 'buddy' };
const favoritesKey = 'bpbFavoriteClimbers';
const favoriteFile = (entries: typeof originalFavorite[]) => JSON.stringify({ schemaVersion: 1, entries });
const favoritePage = async ({ remote = favoriteFile([remoteFavorite]), favoritesEnabled = false, connected = true } = {}) => {
    const h = harness();
    h.values[favoritesKey] = { schemaVersion: 1, entries: [originalFavorite] };
    const lists = climberListsPage(h, { favoritesEnabled, favoritesFile: remote, access: () => connected });
    const messages: StubMessage[] = [];
    const dom = await loadOptions({ enableGithubBackup: false }, { local: h.values, prepareChrome: chrome => {
        h.storage.get = chrome.storage.local.get; h.storage.set = chrome.storage.local.set;
        chrome.permissions = { contains: async () => true };
        chrome.runtime.sendMessage = async message => {
            messages.push(message);
            if (message.type === 'GITHUB_AUTH_STATUS') return { connected, repo: { owner: 'me', name: 'backup' } };
            if (['GITHUB_CLIMBER_LISTS', 'FAVORITES_MUTATE'].includes(message.type!)) return lists.send(message);
            return { ok: true };
        };
    } });
    await waitFor(dom, () => el(dom, 'favorites-backup').disabled === !connected && !el(dom, 'climber-lists-sync-enable').disabled);
    return { dom, lists, messages };
};
test('a migrated favorites-only device shows a mixed switch and can opt both lists in and out', async () => {
    const { dom } = await favoritePage({ favoritesEnabled: true });
    const toggle = el(dom, 'climber-lists-sync-enable');
    await waitFor(dom, () => toggle.indeterminate);
    assert.equal(toggle.checked, false);
    assert.match(el(dom, 'climber-lists-sync-status').textContent, /Only favorites sync/);
    assert.equal(el(dom, 'favorites-backup').textContent, 'Sync now');
    assert.equal(el(dom, 'ignored-backup').textContent, 'Back up now');
    toggle.click();
    await waitFor(dom, () => toggle.checked && !toggle.indeterminate && el(dom, 'ignored-backup').textContent === 'Sync now');
    toggle.click();
    await waitFor(dom, () => !toggle.checked && !toggle.indeterminate && el(dom, 'favorites-backup').textContent === 'Back up now');
});
test('favorites restore previews replacement, guards Undo against another edit, and retains focus', async () => {
    const { dom } = await favoritePage();
    const restore = el(dom, 'favorites-restore'), panel = el(dom, 'favorites-review'), undo = el(dom, 'favorites-restore-undo');
    restore.focus(); restore.click();
    await waitFor(dom, () => !panel.hidden && dom.window.document.activeElement === el(dom, 'favorites-review-cancel'));
    assert.match(el(dom, 'favorites-review-impact').textContent, /1 added and 1 removed on this device/);
    assert.equal(el(dom, 'favorites-review-mode').closest('label')!.hidden, true);
    assert.deepEqual(dom.chrome._localStore[favoritesKey].entries, [originalFavorite]);
    el(dom, 'favorites-review-cancel').click();
    await waitFor(dom, () => panel.hidden && dom.window.document.activeElement === restore);
    restore.click(); await waitFor(dom, () => !panel.hidden);
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => !undo.hidden);
    assert.deepEqual(dom.chrome._localStore[favoritesKey].entries, [remoteFavorite]);
    undo.click(); await waitFor(dom, () => undo.hidden);
    assert.deepEqual(dom.chrome._localStore[favoritesKey].entries, [originalFavorite]);
    restore.click(); await waitFor(dom, () => !panel.hidden);
    el(dom, 'favorites-review-confirm').click(); await waitFor(dom, () => !undo.hidden);
    await dom.chrome.storage.local.set({ [favoritesKey]: { schemaVersion: 1, entries: [originalFavorite, remoteFavorite] } });
    undo.click();
    await waitFor(dom, () => /changed/i.test(el(dom, 'favorites-github-status').textContent));
    assert.deepEqual(dom.chrome._localStore[favoritesKey].entries, [originalFavorite, remoteFavorite]);
});
test('favorites manual backups stop acknowledging the earlier snapshot after a local edit', async () => {
    const { dom, lists } = await favoritePage({ remote: favoriteFile([originalFavorite]) });
    const backup = el(dom, 'favorites-backup');
    backup.click();
    await waitFor(dom, () => !el(dom, 'favorites-review').hidden);
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => /Backed up/.test(el(dom, 'favorites-github-status').textContent));
    await dom.chrome.storage.local.set({ [favoritesKey]: { schemaVersion: 1, entries: [originalFavorite, remoteFavorite] } });
    await waitFor(dom, () => !/Backed up/.test(el(dom, 'favorites-github-status').textContent));
    lists.setRemoteFavorites(favoriteFile([]));
    backup.click();
    await waitFor(dom, () => !el(dom, 'favorites-review').hidden);
    assert.match(el(dom, 'favorites-review-impact').textContent, /2 added and 0 removed on GitHub/);
});
test('a missing backup offers to recreate it without offering an empty replacement', async () => {
    const { dom, lists } = await favoritePage({ remote: favoriteFile([originalFavorite]) });
    const backup = el(dom, 'favorites-backup');
    el(dom, 'climber-lists-sync-enable').click();
    await waitFor(dom, () => backup.textContent === 'Sync now');
    backup.click(); await waitFor(dom, () => /Synced /.test(el(dom, 'favorites-github-status').textContent));
    lists.setRemoteFavorites(null);
    backup.click(); await waitFor(dom, () => !el(dom, 'favorites-review').hidden);
    const mode = el(dom, 'favorites-review-mode');
    assert.equal(mode.value, 'device');
    assert.equal(mode.closest('label')!.hidden, true);
    assert.equal(mode.querySelector('option[value="github"]').disabled, true);
    assert.equal(el(dom, 'favorites-review-confirm').textContent, 'Recreate backup');
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => el(dom, 'favorites-review').hidden && /Synced /.test(el(dom, 'favorites-github-status').textContent));
    assert.deepEqual(dom.chrome._localStore[favoritesKey].entries, [originalFavorite]);
});
test('favorites conflict review applies the selected removal only after confirmation', async () => {
    const { dom, lists } = await favoritePage({ remote: favoriteFile([originalFavorite]) });
    const toggle = el(dom, 'climber-lists-sync-enable'), backup = el(dom, 'favorites-backup');
    toggle.click();
    await waitFor(dom, () => toggle.checked && backup.textContent === 'Sync now');
    backup.click(); await waitFor(dom, () => /Synced /.test(el(dom, 'favorites-github-status').textContent));
    await dom.chrome.storage.local.set({ [favoritesKey]: { schemaVersion: 1, entries: [] } });
    lists.setRemoteFavorites(favoriteFile([{ ...originalFavorite, name: 'Renamed on GitHub' }]));
    backup.click();
    await waitFor(dom, () => !el(dom, 'favorites-review').hidden);
    const choices = el(dom, 'favorites-review-conflicts'), select = choices.querySelector('select');
    assert.match(choices.textContent, /Device: Removed/);
    assert.match(choices.textContent, /GitHub: Renamed on GitHub/);
    el(dom, 'favorites-review-confirm').click();
    assert.equal(dom.window.document.activeElement, select);
    select.value = 'github'; select.dispatchEvent(new dom.window.Event('change'));
    assert.match(el(dom, 'favorites-review-impact').textContent, /1 added and 0 removed on this device/);
    select.value = 'device'; select.dispatchEvent(new dom.window.Event('change'));
    assert.match(el(dom, 'favorites-review-impact').textContent, /0 added and 1 removed on GitHub/);
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => el(dom, 'favorites-review').hidden && /Synced /.test(el(dom, 'favorites-github-status').textContent));
    assert.deepEqual(dom.chrome._localStore[favoritesKey].entries, []);
});
for (const [reason, remote] of [['unknown schema', JSON.stringify({ schemaVersion: 2, entries: [] })],
    ['too many entries', favoriteFile(Array.from({ length: 1501 }, (_, index) => ({ ...originalFavorite, cid: index + 1 })))]]) {
    test(`favorites restore fails before confirmation for ${reason}`, async () => {
        const { dom } = await favoritePage({ remote });
        el(dom, 'favorites-restore').click();
        await waitFor(dom, () => /invalid|valid|format|unavailable/i.test(el(dom, 'favorites-github-status').textContent));
        assert.equal(el(dom, 'favorites-review').hidden, true);
        assert.equal(el(dom, 'favorites-restore-undo').hidden, true);
        assert.deepEqual(dom.chrome._localStore[favoritesKey].entries, [originalFavorite]);
    });
}

test('a disconnected device can turn off its one migrated list locally', async () => {
    const { dom, messages } = await favoritePage({ favoritesEnabled: true, connected: false });
    const toggle = el(dom, 'climber-lists-sync-enable');
    assert.equal(toggle.indeterminate, true);
    assert.match(el(dom, 'climber-lists-sync-status').textContent, /Only favorites sync.*turn off sync/);
    toggle.click();
    await waitFor(dom, () => !toggle.checked && !toggle.indeterminate && toggle.disabled);
    assert.deepEqual(messages.filter(message => ['enable', 'disable'].includes(message.action!)).map(message => message.action), ['disable']);
});

test('accepting a favorites restore after its Undo window allows the next manual backup', async () => {
    const { dom, messages } = await favoritePage();
    const restore = el(dom, 'favorites-restore'), panel = el(dom, 'favorites-review');
    restore.click();
    await waitFor(dom, () => !panel.hidden);
    const delays = accelerateTimeout(dom, 6000);
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => messages.some(message => message.action === 'accept-restore')
        && dom.chrome._localStore.bpbFavoritesSyncState.restoreReceipt === null);
    assert.deepEqual(delays, [6000]);
    assert.equal(el(dom, 'favorites-restore-undo').hidden, true);
    await dom.chrome.storage.local.set({ [favoritesKey]: { schemaVersion: 1, entries: [originalFavorite, remoteFavorite] } });
    el(dom, 'favorites-backup').click();
    await waitFor(dom, () => /Backed up/.test(el(dom, 'favorites-github-status').textContent));
    assert.equal(panel.hidden, true);
});

test('a damaged list sync setting keeps the other list stoppable without replacing the damaged record', async () => {
    const { dom, messages } = await favoritePage({ favoritesEnabled: true });
    const damaged = { schemaVersion: 99, future: 'preserve' };
    await dom.chrome.storage.local.set({ [I.SYNC_KEY]: damaged });
    const toggle = el(dom, 'climber-lists-sync-enable'), status = el(dom, 'climber-lists-sync-status');
    await waitFor(dom, () => status.textContent.includes('Select to stop syncing favorites'));
    assert.equal(toggle.indeterminate, true);
    assert.equal(toggle.disabled, false);
    toggle.click();
    await waitFor(dom, () => !toggle.checked && !toggle.indeterminate && toggle.disabled);
    assert.match(status.textContent, /Ignored climbers sync settings could not be read/);
    assert.deepEqual(dom.chrome._localStore[I.SYNC_KEY], damaged);
    assert.deepEqual(messages.filter(message => ['enable', 'disable'].includes(message.action!)).map(message => message.action), ['disable']);
});
