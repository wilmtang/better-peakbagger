// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://options.better-peakbagger.test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { OptionsPage } from '../helpers/options-page.mts';
import type { PageChrome } from '../helpers/chrome-stub.mts';
import type { StubMessage } from '../helpers/page-types.mts';
import {
    loadFavoritesPage, el, favoriteRow, waitFor, registerCleanup,
    accelerateTimeout, siteTabChrome, buddyCacheFrom, signedOutFetch,
    favoriteKey, buddyCacheKey, favoriteStore, peakbaggerFetch, pageResponse, buddyPageFixture
} from '../helpers/options-page.mts';

type Callback = (value?: unknown) => void;
type Tabs = Record<string, (...args: never[]) => unknown>;
// The favorites mutations and site-tab log the chrome stub records.
const lastMutation = (dom: OptionsPage) => dom.chrome._favoriteMutations.at(-1) as { kind: string; entry: { cid: number }; entries: unknown[] };
const siteTab = (dom: OptionsPage) => dom.chrome._siteTab as { created: { url?: string; active?: boolean }[]; removed: number[] };
const tabsOf = (chrome: PageChrome) => chrome.tabs as Tabs;

registerCleanup();
const cloudflareBody = await readFile(new URL('../fixtures/peakbagger-managed-challenge.html', import.meta.url), 'utf8');

test('favorite removal transfers focus to Undo and restoration to the same row', async () => {
    const entries = [{ cid: 900002, name: 'First', addedAt: 2, source: 'manual' },
        { cid: 900003, name: 'Second', addedAt: 1, source: 'manual' }];
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore(entries) },
    });
    const remove = favoriteRow(dom, 900002)!.querySelector('[data-action="delete"]');
    remove.focus(); remove.click();
    await waitFor(dom, () => favoriteRow(dom, 900002)?.querySelector('[data-action="undo"]'));
    const undo = favoriteRow(dom, 900002)!.querySelector('[data-action="undo"]');
    assert.equal(dom.window.document.activeElement, undo);
    undo.click();
    await waitFor(dom, () => favoriteRow(dom, 900002)?.querySelector('[data-action="delete"]'));
    assert.equal(dom.window.document.activeElement, favoriteRow(dom, 900002)!.querySelector('a'));
});

test('favorite refresh retains the focused identity and leaves unrelated controls alone', async () => {
    const first = { cid: 900002, name: 'First', addedAt: 2, source: 'manual' };
    const second = { cid: 900003, name: 'Second', addedAt: 1, source: 'manual' };
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore([first, second]) },
    });
    favoriteRow(dom, first.cid)!.querySelector('[data-action="delete"]').focus();
    await dom.chrome.storage.local.set({ [favoriteKey]: favoriteStore([
        { ...first, name: 'First renamed', addedAt: 0 }, second,
    ]) });
    await waitFor(dom, () => favoriteRow(dom, first.cid)?.textContent.includes('First renamed'));
    assert.equal(dom.window.document.activeElement, favoriteRow(dom, first.cid)!.querySelector('[data-action="delete"]'));
    const search = el(dom, 'favorites-search'); search.focus();
    await dom.chrome.storage.local.set({ [favoriteKey]: favoriteStore([second]) });
    await waitFor(dom, () => !favoriteRow(dom, first.cid));
    assert.equal(dom.window.document.activeElement, search);
});

test('focused favorite Undo expiry moves to a nearby row or the search field', async () => {
    let expire!: () => void;
    const entries = [{ cid: 900002, name: 'First', addedAt: 2, source: 'manual' },
        { cid: 900003, name: 'Second', addedAt: 1, source: 'manual' }];
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore(entries) }, prepareWindow: win => {
            const nativeSet = win.setTimeout.bind(win);
            win.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => ms === 6000 ? (expire = fn, -1234) : nativeSet(fn, ms, ...args)) as typeof win.setTimeout;
        },
    });
    for (const cid of [900002, 900003]) {
        const remove = favoriteRow(dom, cid)!.querySelector('[data-action="delete"]');
        remove.focus(); remove.click();
        await waitFor(dom, () => favoriteRow(dom, cid)?.querySelector('[data-action="undo"]'));
        expire();
        assert.equal(dom.window.document.activeElement, cid === 900002
            ? favoriteRow(dom, 900003)!.querySelector('a') : el(dom, 'favorites-search'));
    }
});

test('favorite manager follows external source and buddy-removal settings in both directions', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' });
    for (const source of ['buddies', 'custom']) {
        await dom.chrome.storage.sync.set({ bpbSettings: {
            ...dom.chrome._store.bpbSettings, favoritesSource: source,
            removeFavoriteWhenBuddyRemoved: source === 'buddies',
        } });
        const selected = dom.window.document.querySelector('input[name="favorites-source"]:checked');
        assert.equal(selected.value, source);
        assert.equal(el(dom, 'favorites-custom-panel').hidden, source !== 'custom');
        assert.equal(el(dom, 'favorites-remove-with-buddy').checked, source === 'buddies');
    }
});

test('a stale initial settings read cannot overwrite an external favorite-source change', async () => {
    let releaseRead: (() => void) | undefined;
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareChrome: chrome => {
            const get = chrome.storage.sync.get;
            let reads = 0;
            chrome.storage.sync.get = async key => {
                const snapshot = await get(key);
                if (++reads === 2) await new Promise<void>(resolve => { releaseRead = resolve; });
                return snapshot;
            };
        },
    });
    assert.equal(typeof releaseRead, 'function');
    await dom.chrome.storage.sync.set({ bpbSettings: {
        favoritesSource: 'buddies', removeFavoriteWhenBuddyRemoved: true,
    } });
    releaseRead!();
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    assert.equal(dom.window.document.querySelector('input[name="favorites-source"]:checked').value, 'buddies');
    assert.equal(el(dom, 'favorites-remove-with-buddy').checked, true);
});

test('favorite setting rollback uses the latest external confirmed values', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' });
    await dom.chrome.storage.sync.set({ bpbSettings: {
        favoritesSource: 'buddies', removeFavoriteWhenBuddyRemoved: true,
    } });
    dom.chrome.storage.sync.set = async () => { throw new Error('storage unavailable'); };
    const custom = dom.window.document.querySelector('input[name="favorites-source"][value="custom"]');
    custom.checked = true; custom.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => /couldn’t be saved/.test(el(dom, 'status-error-text').textContent));
    assert.equal(dom.window.document.querySelector('input[name="favorites-source"]:checked').value, 'buddies');
    assert.equal(el(dom, 'favorites-remove-with-buddy').checked, true);
});

test('an old setting write reply cannot replace a newer external preference', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'buddies' });
    let finishWrite: Callback | undefined;
    const nativeSend = dom.chrome.runtime.sendMessage;
    Object.defineProperty(dom.chrome.runtime, 'sendMessage', { value: (message: StubMessage) =>
        message.type === 'SETTINGS_PATCH' ? new Promise(resolve => { finishWrite = resolve; }) : nativeSend(message),
    });
    const custom = dom.window.document.querySelector('input[name="favorites-source"][value="custom"]');
    custom.checked = true; custom.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => finishWrite);
    await dom.chrome.storage.sync.set({ bpbSettings: {
        favoritesSource: 'buddies', removeFavoriteWhenBuddyRemoved: true,
    } });
    finishWrite!({ ok: true, settings: { favoritesSource: 'custom' } });
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    assert.equal(dom.window.document.querySelector('input[name="favorites-source"]:checked').value, 'buddies');
    assert.equal(el(dom, 'favorites-remove-with-buddy').checked, true);
});

test('favorite Undo explains an intervening ignore and preserves both lists', async () => {
    const entry = { cid: 900002, name: 'Casey Alpine', addedAt: 1, source: 'manual' };
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore([entry]) },
    });
    favoriteRow(dom, 900002)!.querySelector('[data-action="delete"]').click();
    await waitFor(dom, () => favoriteRow(dom, 900002)!.querySelector('[data-action="undo"]'));
    await dom.chrome.storage.local.set({ bpbIgnoredClimbers: { schemaVersion: 1, revision: 1, entries: [entry] } });
    favoriteRow(dom, 900002)!.querySelector('[data-action="undo"]').click();
    await waitFor(dom, () => /Unignore/.test(el(dom, 'status-error-text').textContent));
    assert.match(el(dom, 'status-error-text').textContent, /Casey Alpine.*Unignore/);
    assert.equal(dom.chrome._localStore[favoriteKey].entries.length, 0);
    assert.equal(dom.chrome._localStore.bpbIgnoredClimbers.entries[0].cid, 900002);
});

test('favorite source defaults to buddies and switching to custom persists', async () => {
    const dom = await loadFavoritesPage({});
    const buddies = dom.window.document.querySelector('input[name="favorites-source"][value="buddies"]');
    const custom = dom.window.document.querySelector('input[name="favorites-source"][value="custom"]');
    const removeWithBuddy = el(dom, 'favorites-remove-with-buddy');
    assert.equal(buddies.checked, true);
    assert.equal(el(dom, 'favorites-buddy-panel').hidden, false);
    assert.equal(el(dom, 'favorites-custom-panel').hidden, true);
    assert.equal(removeWithBuddy.checked, false, 'removing a Buddy is non-destructive by default');
    assert.match(el(dom, 'favorites-buddy-cache-hint').textContent,
        /saved copy of your Buddy List for up to 7 days/);
    assert.match(el(dom, 'favorites-buddy-cache-hint').textContent,
        /Changes made on Peakbagger may not appear immediately; choose Refresh now after editing your buddies/);

    custom.checked = true;
    custom.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => dom.chrome._store.bpbSettings.favoritesSource === 'custom');
    assert.equal(el(dom, 'favorites-buddy-panel').hidden, true);
    assert.equal(el(dom, 'favorites-custom-panel').hidden, false);

    removeWithBuddy.checked = true;
    removeWithBuddy.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => dom.chrome._store.bpbSettings.removeFavoriteWhenBuddyRemoved === true);
});

test('adding a climber by id resolves and validates the public profile', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareWindow: window => { window.fetch = peakbaggerFetch({ climberCid: 900002 }); },
    });
    el(dom, 'favorites-add-input').value = '900002';
    el(dom, 'favorites-add-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey]?.entries?.length === 1);

    const entry = dom.chrome._localStore[favoriteKey].entries[0];
    assert.equal(entry.cid, 900002);
    assert.equal(entry.name, 'Alex Doe');
    assert.equal(entry.source, 'manual');
    assert.equal(lastMutation(dom).kind, 'add');
    assert.equal(lastMutation(dom).entry.cid, 900002);
    assert.equal(favoriteRow(dom, 900002)!.querySelector('.favorite-name').textContent, 'Alex Doe');
    assert.match(favoriteRow(dom, 900002)!.textContent, /#900002.*Manual/);
});

test('removing a custom favorite is reversible and list sorting is explicit', async () => {
    const entries = [
        { cid: 900002, name: 'Zulu Climber', addedAt: 20, source: 'manual' },
        { cid: 900003, name: 'Alpha Climber', addedAt: 10, source: 'buddy' },
    ];
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore(entries) },
    });
    await waitFor(dom, () => dom.window.document.querySelectorAll('.favorite-item').length === 2);
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-name'), node => node.textContent),
        ['Zulu Climber', 'Alpha Climber'], 'newest-first is the initial sort');
    el(dom, 'favorites-sort').value = 'name';
    el(dom, 'favorites-sort').dispatchEvent(new dom.window.Event('change'));
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-name'), node => node.textContent),
        ['Alpha Climber', 'Zulu Climber']);

    const remove = favoriteRow(dom, 900002)!.querySelector('[data-action="delete"]');
    assert.equal(remove.textContent, 'Remove');
    remove.click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey].entries.length === 1);
    assert.match(favoriteRow(dom, 900002)!.textContent, /Favorite removed\s*Undo/);
    favoriteRow(dom, 900002)!.querySelector('[data-action="undo"]').click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey].entries.length === 2
        && favoriteRow(dom, 900002)?.querySelector('.favorite-name'));
    assert.equal(dom.chrome._localStore[favoriteKey].entries.some(entry => entry.cid === 900002), true);
});

test('custom favorites show a live total and fuzzy-search names and ids', async () => {
    const entries = [
        { cid: 18950, name: 'Kríshna Dase, KD', addedAt: 30, source: 'manual' },
        { cid: 900003, name: 'Nick McMillen', addedAt: 20, source: 'manual' },
        { cid: 900004, name: 'Alpine Casey', addedAt: 10, source: 'buddy' },
    ];
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore(entries) },
    });
    await waitFor(dom, () => dom.window.document.querySelectorAll('.favorite-item').length === 3);
    assert.equal(el(dom, 'favorites-count').textContent, '3 favorites');

    const search = el(dom, 'favorites-search');
    search.value = 'krsihna dse';
    search.dispatchEvent(new dom.window.Event('input'));
    assert.equal(el(dom, 'favorites-count').textContent, '1 of 3 favorites');
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-name'), node => node.textContent),
        ['Kríshna Dase, KD']);

    search.value = '900003';
    search.dispatchEvent(new dom.window.Event('input'));
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-name'), node => node.textContent),
        ['Nick McMillen']);

    search.value = 'no such climber';
    search.dispatchEvent(new dom.window.Event('input'));
    assert.equal(el(dom, 'favorites-count').textContent, '0 of 3 favorites');
    assert.equal(el(dom, 'favorites-list').hidden, true);
    assert.equal(el(dom, 'favorites-empty').textContent, 'No favorites match “no such climber”.');
});

test('custom favorites show source counts and compose source filtering with search', async () => {
    const entries = [
        { cid: 18950, name: 'Kríshna Dase, KD', addedAt: 30, source: 'manual' },
        { cid: 900003, name: 'Nick McMillen', addedAt: 20, source: 'manual' },
        { cid: 900004, name: 'Alpine Casey', addedAt: 10, source: 'buddy' },
    ];
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore(entries) },
    });
    await waitFor(dom, () => dom.window.document.querySelectorAll('.favorite-item').length === 3);
    const filter = (source: string) => dom.window.document.querySelector(`[data-favorites-source-filter="${source}"]`);
    const sourceCount = (source: string) => filter(source)!.querySelector('[data-favorites-source-count]').textContent;

    assert.deepEqual(['all', 'buddy', 'manual'].map(sourceCount), ['3', '1', '2']);
    assert.equal(filter('all').getAttribute('aria-pressed'), 'true');
    assert.equal(filter('buddy').getAttribute('aria-label'), 'Show 1 favorite added from buddies');
    assert.equal(filter('manual').getAttribute('aria-label'), 'Show 2 manually added favorites');

    filter('buddy').click();
    assert.equal(filter('buddy').getAttribute('aria-pressed'), 'true');
    assert.equal(el(dom, 'favorites-count').textContent, '1 of 3 favorites');
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-name'), node => node.textContent),
        ['Alpine Casey']);

    const search = el(dom, 'favorites-search');
    search.value = 'nick';
    search.dispatchEvent(new dom.window.Event('input'));
    assert.equal(el(dom, 'favorites-count').textContent, '0 of 3 favorites');
    assert.equal(el(dom, 'favorites-empty').textContent, 'No favorites added from buddies match “nick”.');

    filter('manual').click();
    assert.equal(el(dom, 'favorites-count').textContent, '1 of 3 favorites');
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-name'), node => node.textContent),
        ['Nick McMillen']);
    search.value = '';
    search.dispatchEvent(new dom.window.Event('input'));
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-name'), node => node.textContent),
        ['Kríshna Dase, KD', 'Nick McMillen']);
});

test('Refresh now stores the signed-in owner Buddy List cache', async () => {
    const requests: string[] = [];
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => {
            const respond = peakbaggerFetch();
            window.fetch = (url: RequestInfo | URL) => {
                requests.push(String(url));
                return respond(url);
            };
        },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => dom.chrome._localStore[buddyCacheKey]?.entries?.length === 6);
    assert.equal(dom.chrome._localStore[buddyCacheKey].ownerCid, 900001);
    assert.match(el(dom, 'favorites-buddy-status').textContent, /6 buddies · updated just now/);
    assert.deepEqual(requests, ['https://www.peakbagger.com/report/report.aspx?r=b']);
});

test('failed Buddy refresh links to the Buddy List instead of the home page', async () => {
    const requests: string[] = [];
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => {
            window.fetch = async (url: RequestInfo | URL) => {
                requests.push(String(url));
                return pageResponse('', 500);
            };
        },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /temporarily unavailable \(HTTP 500\)/.test(el(dom, 'favorites-buddy-status').textContent));
    const recovery = el(dom, 'favorites-buddy-status').querySelector('a');
    assert.deepEqual(requests, ['https://www.peakbagger.com/report/report.aspx?r=b']);
    assert.equal(recovery.textContent, 'Open Buddy List');
    assert.equal(recovery.href, 'https://www.peakbagger.com/report/report.aspx?r=b');
});

test('Buddy refresh distinguishes Cloudflare, network, and parser failures', async () => {
    const cases = [
        {
            response: async () => pageResponse('<html><title>Just a moment...</title></html>', 403),
            expected: /asking for a human check/i,
            action: 'Complete check on Peakbagger',
        },
        {
            response: async () => { throw new TypeError('Failed to fetch'); },
            expected: /could not reach Peakbagger/i,
            action: 'Open Buddy List',
        },
    ];
    for (const item of cases) {
        const dom = await loadFavoritesPage({}, {
            prepareWindow: window => { window.fetch = item.response; },
        });
        el(dom, 'favorites-refresh-buddies').click();
        await waitFor(dom, () => item.expected.test(el(dom, 'favorites-buddy-status').textContent));
        assert.equal(el(dom, 'favorites-buddy-status').querySelector('a').textContent, item.action);
        assert.equal(dom.chrome._localStore[buddyCacheKey], undefined);
    }

    const parserDom = await loadFavoritesPage({}, {
        prepareWindow: window => {
            window.fetch = peakbaggerFetch();
            Object.defineProperty(window, 'DOMParser', {
                configurable: true,
                value: class { parseFromString() { throw new Error('broken parser'); } },
            });
        },
    });
    el(parserDom, 'favorites-refresh-buddies').click();
    await waitFor(parserDom, () => /could not parse the Buddy List/i.test(
        el(parserDom, 'favorites-buddy-status').textContent
    ));
    assert.equal(parserDom.chrome._localStore[buddyCacheKey], undefined);
});

test('an unavailable Buddy worker reports reload guidance without fetching or importing prematurely', async () => {
    for (const phase of ['begin', 'publish']) {
        for (const reply of [null, { ok: true }, 'transport-error']) {
            let fetches = 0;
            const originalCache = { ...buddyCacheFrom(), fetchedAt: 1 };
            const originalFavorites = favoriteStore([{ cid: 900099, name: 'Manual Favorite', addedAt: 1, source: 'manual' }]);
            const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
                local: { [buddyCacheKey]: originalCache, [favoriteKey]: originalFavorites },
                prepareChrome: chrome => {
                    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
                    Object.defineProperty(chrome.runtime, 'sendMessage', { configurable: true, value: async (message: StubMessage) => {
                        if (message?.type === 'BUDDY_CACHE_UPDATE' && message.phase === phase) {
                            if (reply === 'transport-error') throw new Error('Could not establish connection. Receiving end does not exist.');
                            return reply;
                        }
                        return send(message);
                    } });
                },
                prepareWindow: window => {
                    const fetchBuddies = peakbaggerFetch();
                    window.fetch = (url: RequestInfo | URL) => { fetches++; return fetchBuddies(url); };
                },
            });
            el(dom, 'favorites-sync-buddies').click();
            await waitFor(dom, () => el(dom, 'favorites-sync-buddies').getAttribute('aria-disabled') === 'false');
            assert.match(el(dom, 'favorites-import-status').textContent, /Reload the extension, then reload this page/i,
                `${phase}: ${JSON.stringify(reply)}`);
            assert.doesNotMatch(el(dom, 'favorites-import-status').textContent, /loaded|could not save|reach Peakbagger/i);
            assert.equal(el(dom, 'favorites-import-status').querySelector('a'), null);
            assert.equal(fetches, phase === 'begin' ? 0 : 1);
            assert.deepEqual(dom.chrome._localStore[buddyCacheKey], originalCache);
            assert.deepEqual(dom.chrome._localStore[favoriteKey], originalFavorites);
            assert.equal(dom.chrome._favoriteMutations.length, 0);
        }
    }
});

test('a failed initial Buddy cache read does not claim the list loaded', async () => {
    let fetches = 0;
    const dom = await loadFavoritesPage({}, {
        prepareChrome: chrome => {
            const get = chrome.storage.local.get;
            chrome.storage.local.get = keys => Array.isArray(keys) && keys.includes('bpbBuddyCacheEpoch')
                ? Promise.reject(new Error('storage unavailable')) : get(keys);
        },
        prepareWindow: window => { window.fetch = async () => { fetches++; throw new Error('unexpected fetch'); }; },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => !el(dom, 'favorites-refresh-buddies').disabled);
    assert.match(el(dom, 'favorites-buddy-status').textContent, /could not read your saved Buddy List/i);
    assert.doesNotMatch(el(dom, 'favorites-buddy-status').textContent, /loaded|could not save/i);
    assert.equal(el(dom, 'favorites-buddy-status').querySelector('a'), null);
    assert.equal(fetches, 0);
});

test('a Buddy cache write failure is not mislabeled as a Peakbagger request failure', async () => {
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = peakbaggerFetch(); },
    });
    const originalSet = dom.chrome.storage.local.set;
    dom.chrome.storage.local.set = async patch => {
        if (buddyCacheKey in patch) throw new Error('storage unavailable');
        return originalSet(patch);
    };
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /loaded, but Better Peakbagger could not save it on this device/i.test(
        el(dom, 'favorites-buddy-status').textContent
    ));
    assert.match(el(dom, 'favorites-buddy-status').textContent, /6 buddies/,
        'the fetched list remains usable for this session');
    assert.equal(el(dom, 'favorites-buddy-status').querySelector('a'), null,
        'a local storage failure must not send the user to Peakbagger');
});

test('an options refresh cannot replace a Buddy change confirmed while its report was loading', async () => {
    let release: ((response: Response) => void) | undefined;
    const dom = await loadFavoritesPage({ favoritesSource: 'buddies' }, {
        prepareWindow: window => { window.fetch = () => new Promise<Response>(resolve => { release = resolve; }); },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => release);
    const send = (message: Record<string, unknown>) => dom.chrome.runtime.sendMessage({ type: 'CLIMBER_BUDDY_ACTION', ...message }) as Promise<{ token?: string }>;
    const lease = await send({ phase: 'begin', ownerCid: 900001, cid: 900002, name: 'Confirmed Buddy', action: 'add' });
    await send({ phase: 'dispatch', token: lease.token });
    await send({ phase: 'complete', token: lease.token, buddy: true });
    const confirmed = structuredClone(dom.chrome._localStore[buddyCacheKey]);
    release!(pageResponse('<div>Logged in: Test | <a href="https://www.peakbagger.com/climber/climber.aspx?cid=900001">My Home Page</a></div>'
        + '<h1>Buddy List</h1><table id="RGridView"><tr><th>Climber</th></tr></table>'));
    await waitFor(dom, () => !el(dom, 'favorites-refresh-buddies').disabled
        && /1 buddy.*changed during refresh/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.deepEqual(dom.chrome._localStore[buddyCacheKey], confirmed);
    assert.match(el(dom, 'favorites-buddy-status').textContent, /1 buddy.*changed during refresh/);
});

test('Buddy refresh fails closed when the report has no signed-in owner identity', async () => {
    const signedOutReport = buddyPageFixture.replace('>My Home Page<', '>Public profile<');
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => {
            window.fetch = async () => pageResponse(signedOutReport);
        },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /Sign in to Peakbagger/.test(el(dom, 'favorites-buddy-status').textContent));
    const recovery = el(dom, 'favorites-buddy-status').querySelector('a');
    assert.equal(dom.chrome._localStore[buddyCacheKey], undefined);
    assert.equal(recovery.textContent, 'Sign in to Peakbagger');
    assert.equal(recovery.href, 'https://www.peakbagger.com/Default.aspx');
});

test('sync is additive while mirror requires destructive confirmation and supports Undo', async () => {
    const manual = { cid: 900099, name: 'Manual Favorite', addedAt: 1, source: 'manual' };
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore([manual]) },
        prepareWindow: window => { window.fetch = peakbaggerFetch(); },
    });
    await waitFor(dom, () => favoriteRow(dom, manual.cid));

    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey]?.entries?.length === 7);
    assert.equal(lastMutation(dom).kind, 'merge-buddies');
    assert.equal(lastMutation(dom).entries.length, 6);
    assert.equal(el(dom, 'favorites-import-status').textContent,
        '6 buddies added.');
    assert.equal(dom.chrome._localStore[favoriteKey].entries[0].cid, manual.cid,
        'sync preserves the existing manual entry and its metadata');

    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').hidden === false);
    assert.ok(el(dom, 'favorites-mirror-confirmation').closest('#favorites-custom-panel'),
        'the mirror confirmation stays beside the Mirror control');
    assert.equal(dom.chrome._localStore[favoriteKey].entries.length, 7,
        'loading the mirror preview must not mutate favorites');
    assert.equal(dom.chrome._localStore[favoriteKey].entries.some(entry => entry.cid === manual.cid), true);
    assert.match(el(dom, 'favorites-mirror-confirmation-detail').textContent,
        /0 buddies will be added\. 1 custom favorite will be removed\./);
    assert.match(el(dom, 'favorites-mirror-confirmation-detail').textContent,
        /exactly match your 6 current buddies/);
    assert.match(el(dom, 'favorites-mirror-confirmation-detail').textContent, /undo for 6 seconds/);
    assert.equal(el(dom, 'favorites-mirror-confirm').textContent, 'Replace custom list');
    assert.equal(dom.window.document.activeElement, el(dom, 'favorites-mirror-cancel'));

    el(dom, 'favorites-mirror-cancel').click();
    assert.equal(el(dom, 'favorites-mirror-confirmation').hidden, true);
    assert.equal(dom.chrome._localStore[favoriteKey].entries.some(entry => entry.cid === manual.cid), true,
        'cancelling the confirmation must leave favorites untouched');

    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').hidden === false);
    el(dom, 'favorites-mirror-confirm').click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey].entries.length === 6
        && !dom.chrome._localStore[favoriteKey].entries.some(entry => entry.cid === manual.cid)
        && /Mirror complete/.test(el(dom, 'favorites-import-status').textContent));
    assert.equal(el(dom, 'favorites-import-status').textContent,
        'Mirror complete: 0 added, 1 removed. Custom list now has 6 climbers.');
    assert.equal(el(dom, 'favorites-undo-all').hidden, false);
    assert.match(el(dom, 'favorites-undo-message').textContent, /replaced with your Buddy List/);

    el(dom, 'favorites-undo-all-button').click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey].entries.length === 7
        && dom.chrome._localStore[favoriteKey].entries.some(entry => entry.cid === manual.cid));
});

test('a failed Buddy mirror keeps its reviewed replacement visible and retryable', async () => {
    const manual = { cid: 900099, name: 'Manual Favorite', addedAt: 1, source: 'manual' };
    let buddyLoads = 0;
    let rejectFirstWrite: ((error: Error) => void) | undefined;
    let favoriteWriteAttempts = 0;
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore([manual]) },
        prepareChrome: chrome => {
            const nativeSet = chrome.storage.local.set;
            chrome.storage.local.set = (patch: Record<string, unknown>) => {
                if (!(favoriteKey in patch) || favoriteWriteAttempts++ > 0) return nativeSet(patch);
                return new Promise((resolve, reject) => { rejectFirstWrite = reject; });
            };
        },
        prepareWindow: window => {
            const fetchBuddyList = peakbaggerFetch();
            window.fetch = (url: RequestInfo | URL) => {
                buddyLoads++;
                return fetchBuddyList(url);
            };
        },
    });
    await waitFor(dom, () => favoriteRow(dom, manual.cid));

    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').hidden === false);
    const reviewedImpact = el(dom, 'favorites-mirror-confirmation-detail').textContent;
    el(dom, 'favorites-mirror-confirm').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').getAttribute('aria-busy') === 'true');
    await waitFor(dom, () => typeof rejectFirstWrite === 'function');

    assert.equal(dom.window.document.activeElement, el(dom, 'favorites-mirror-confirmation'));
    assert.equal(el(dom, 'favorites-mirror-confirm').disabled, true);
    assert.equal(el(dom, 'favorites-mirror-cancel').disabled, true);
    assert.equal(dom.window.document.querySelector('input[name="favorites-source"]:not(:disabled)'), null);
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
    }));
    el(dom, 'favorites-mirror-cancel').dispatchEvent(new dom.window.MouseEvent('click', {
        bubbles: true,
    }));
    assert.equal(el(dom, 'favorites-mirror-confirmation').hidden, false);
    assert.equal(el(dom, 'favorites-mirror-confirmation-detail').textContent, reviewedImpact);

    rejectFirstWrite!(new Error('storage unavailable'));
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').getAttribute('aria-busy') === null
        && dom.window.document.activeElement === el(dom, 'favorites-mirror-confirm'));
    assert.equal(el(dom, 'favorites-mirror-confirmation').hidden, false);
    assert.equal(el(dom, 'favorites-mirror-confirm').disabled, false);
    assert.equal(el(dom, 'favorites-mirror-cancel').disabled, false);
    assert.equal(dom.window.document.querySelectorAll('input[name="favorites-source"]:not(:disabled)').length, 2);
    assert.equal(el(dom, 'favorites-mirror-confirmation-detail').textContent, reviewedImpact);
    assert.equal(buddyLoads, 1);

    el(dom, 'favorites-mirror-confirm').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').hidden === true
        && dom.chrome._localStore[favoriteKey].entries.length === 6);
    assert.equal(buddyLoads, 1, 'retrying must reuse the reviewed Buddy replacement');
    assert.equal(favoriteWriteAttempts, 2);
});

test('mirror reports additions and zero removals before and after replacement', async () => {
    const existingBuddy = { cid: 710195, name: 'Existing Buddy', addedAt: 1, source: 'manual' };
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore([existingBuddy]) },
        prepareWindow: window => { window.fetch = peakbaggerFetch(); },
    });
    await waitFor(dom, () => favoriteRow(dom, existingBuddy.cid));

    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').hidden === false);
    assert.match(el(dom, 'favorites-mirror-confirmation-detail').textContent,
        /5 buddies will be added\. 0 custom favorites will be removed\./);
    assert.match(el(dom, 'favorites-mirror-confirmation-detail').textContent,
        /exactly match your 6 current buddies/);

    el(dom, 'favorites-mirror-confirm').click();
    await waitFor(dom, () => /Mirror complete/.test(el(dom, 'favorites-import-status').textContent));
    assert.equal(el(dom, 'favorites-import-status').textContent,
        'Mirror complete: 5 added, 0 removed. Custom list now has 6 climbers.');

    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => /Up to date/.test(el(dom, 'favorites-import-status').textContent));
    assert.equal(el(dom, 'favorites-import-status').textContent, 'Up to date with your 6 buddies.');
    assert.equal(el(dom, 'favorites-sync-undo').hidden, true, 'nothing was added, so there is nothing to undo');
});

test('a stale replacement preserves the prior Undo expiry and the concurrent edit', async () => {
    // The six-second Undo timers the page schedules, held for the test to fire.
    const undoTimers: { id: number; callback: () => void; cleared: boolean }[] = [];
    const manual = { cid: 900099, name: 'Manual Favorite', addedAt: 1, source: 'manual' };
    const concurrent = { cid: 900100, name: 'Other Tab Favorite', addedAt: 2, source: 'manual' };
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore([manual]) },
        prepareWindow: window => {
            window.fetch = peakbaggerFetch();
            const nativeSetTimeout = window.setTimeout.bind(window);
            const nativeClearTimeout = window.clearTimeout.bind(window);
            let nextUndoTimer = -1;
            window.setTimeout = ((callback: () => void, delay = 0, ...args: unknown[]) => {
                if (delay !== 6000) return nativeSetTimeout(callback, delay, ...args);
                const timer = { id: nextUndoTimer--, callback, cleared: false };
                undoTimers.push(timer);
                return timer.id;
            }) as typeof window.setTimeout;
            window.clearTimeout = ((id?: number) => {
                const timer = undoTimers.find(candidate => candidate.id === id);
                if (timer) timer.cleared = true;
                else nativeClearTimeout(id);
            }) as typeof window.clearTimeout;
        },
    });

    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').hidden === false);
    el(dom, 'favorites-mirror-confirm').click();
    await waitFor(dom, () => el(dom, 'favorites-undo-all').hidden === false);
    assert.equal(undoTimers.length, 1);

    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => el(dom, 'favorites-mirror-confirmation').hidden === false);
    const current = dom.chrome._localStore[favoriteKey];
    await dom.chrome.storage.local.set({
        [favoriteKey]: favoriteStore([...current.entries, concurrent]),
    });
    el(dom, 'favorites-mirror-confirm').click();

    await waitFor(dom, () => /changed in another tab/i.test(el(dom, 'status-error-text').textContent));
    assert.equal(undoTimers[0].cleared, false,
        'a rejected replacement must not cancel the prior successful replacement expiry');
    assert.equal(dom.chrome._localStore[favoriteKey].entries.some(entry => entry.cid === concurrent.cid), true);

    undoTimers[0].callback();
    assert.equal(el(dom, 'favorites-undo-all').hidden, true);
});

test('sync reports buddies skipped when custom favorites are full', async () => {
    const fullList = Array.from({ length: 1500 }, (_, index) => ({
        cid: index + 1,
        name: `Favorite ${index + 1}`,
        addedAt: 1,
        source: 'manual',
    }));
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [favoriteKey]: favoriteStore(fullList) },
        prepareWindow: window => { window.fetch = peakbaggerFetch(); },
    });
    await waitFor(dom, () => favoriteRow(dom, 1500));

    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => /not added/.test(el(dom, 'favorites-import-status').textContent));
    assert.equal(el(dom, 'favorites-import-status').textContent,
        '6 not added: favorites can hold up to 1,500 climbers.');
    assert.equal(dom.chrome._localStore[favoriteKey].entries.length, 1500);
});

test('custom import accepts a valid 200 Buddy report carrying Cloudflare metadata', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareWindow: window => {
            window.fetch = async () => new Response(`${buddyPageFixture}<script>window._cf_chl_opt={}</script>`,
                { status: 200, headers: { 'cf-mitigated': 'challenge' } });
        },
    });

    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey]?.entries?.length === 6);
    await waitFor(dom, () => el(dom, 'favorites-import-status').textContent === '6 buddies added.');
    assert.doesNotMatch(el(dom, 'favorites-import-status').textContent, /human check/i);
});

test('custom import opens a first-party helper when extension cookies look signed out', async () => {
    const opened: unknown[] = [];
    const updated: unknown[] = [];
    const removed: number[] = [];
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareChrome: chrome => {
            chrome.runtime.getURL = (path: string) => `chrome-extension://test-extension/${path}`;
            chrome.tabs = {
                create: (details: { url: string }, callback: Callback) => {
                    opened.push(structuredClone(details));
                    callback({ id: 77 });
                    setTimeout(() => { void chrome.storage.local.set({
                        [buddyCacheKey]: {
                            ownerCid: 900001,
                            entries: [
                                { cid: 900002, name: 'First Buddy' },
                                { cid: 900003, name: 'Second Buddy' },
                            ],
                            fetchedAt: Date.now(),
                        },
                    }); }, 0);
                },
                update: (tabId: number, details: unknown) => { updated.push({ tabId, details }); },
                remove: (tabId: number, callback: Callback) => {
                    removed.push(tabId);
                    callback();
                },
                sendMessage: (_tabId: number, _message: unknown, callback: Callback) => callback({
                    url: 'https://www.peakbagger.com/report/report.aspx?r=b',
                    cache: chrome._localStore[buddyCacheKey],
                }),
            };
        },
        prepareWindow: window => {
            window.fetch = async () => pageResponse('<a href="/Default.aspx">Log In</a>');
        },
    });

    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey]?.entries?.length === 2);
    assert.deepEqual(opened, [{
        url: 'chrome-extension://test-extension/options/buddy-refresh.html',
        active: false,
    }]);
    assert.deepEqual(updated, [], 'the helper must not race a second navigation');
    assert.deepEqual(removed, [77]);
    await waitFor(dom, () => el(dom, 'favorites-import-status').textContent === '2 buddies added.');
});

test('Buddy fallback starts the packaged helper without racing an initial blank navigation', async () => {
    const created: unknown[] = [], removed: number[] = [];
    let cache: unknown = null;
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareWindow: window => { window.fetch = signedOutFetch(); },
        prepareChrome: chrome => {
            chrome.runtime.getURL = (page: string) => `chrome-extension://test-extension/${page}`;
            chrome.tabs = {
                create(details: { url: string }, callback: Callback) {
                    created.push(structuredClone(details));
                    // Model an early helper response before create's callback.
                    // A second update while the original blank is provisional
                    // is deliberately ineffective, matching the failed trace.
                    if (details.url.endsWith('/options/buddy-refresh.html')) cache = buddyCacheFrom();
                    callback({ id: 77, url: details.url });
                },
                update(_id: number, _details: unknown, callback?: Callback) { callback?.({ id: 77, status: 'loading' }); },
                sendMessage(_id: number, _message: unknown, callback: Callback) {
                    callback({ url: 'https://www.peakbagger.com/report/report.aspx?r=b', cache });
                },
                remove(id: number, callback?: Callback) { removed.push(id); callback?.(); },
            };
        },
    });
    accelerateTimeout(dom, 8000);
    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => el(dom, 'favorites-import-status').textContent === '6 buddies added.');
    assert.equal(dom.chrome._localStore[favoriteKey].entries.length, 6);
    assert.deepEqual(created, [{ url: 'chrome-extension://test-extension/options/buddy-refresh.html', active: false }]);
    assert.deepEqual(removed, [77]);
});

test('custom import keeps a failed Buddy refresh visible beside the buttons', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareWindow: window => { window.fetch = async () => pageResponse('', 500); },
    });
    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => /temporarily unavailable/.test(el(dom, 'favorites-import-status').textContent));
    assert.equal(el(dom, 'favorites-import-status').hidden, false);
    assert.equal(el(dom, 'favorites-import-status').querySelector('a').textContent, 'Open Buddy List');
    assert.equal(dom.chrome._localStore[favoriteKey], undefined);
});

test('a cookie-blocked Buddy read recovers through the first-party helper tab', async () => {
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = signedOutFetch(); },
        prepareChrome: siteTabChrome({
            onNavigate: ({ chrome }) => {
                void chrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
            },
        }),
    });

    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /6 buddies/.test(el(dom, 'favorites-buddy-status').textContent));
    // The first navigation is a packaged document, with no provisional blank
    // followed by a competing update.
    assert.equal(siteTab(dom).created.length, 1);
    assert.equal(siteTab(dom).created[0].url, 'chrome-extension://test-extension/options/buddy-refresh.html');
    assert.equal(siteTab(dom).created[0].active, false);
    assert.deepEqual(siteTab(dom).removed, [77], 'the helper tab must never be left open');
});

test('a managed-challenge 403 recovers through its own first-party Buddy tab', async () => {
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
        prepareChrome: siteTabChrome({ onNavigate: ({ chrome }) => {
            void chrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
        } }),
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /6 buddies/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.doesNotMatch(el(dom, 'favorites-buddy-status').textContent, /human check/);
    assert.equal(el(dom, 'status-error').hidden, true);
    assert.deepEqual(siteTab(dom).removed, [77]);
});

test('challenge recovery also supports the Firefox promise-based tab API', async () => {
    const removed: number[] = [];
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => {
            (window as { browser?: unknown }).browser = window.chrome;
            window.fetch = async () => pageResponse(cloudflareBody, 403);
        },
        prepareChrome: chrome => {
            chrome.tabs = {
                query: async () => [],
                create: async (details: { active?: boolean }) => {
                    assert.equal(details.active, false);
                    await chrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
                    return { id: 77 };
                },
                sendMessage: async () => ({ url: 'https://www.peakbagger.com/report/report.aspx?r=b', cache: buddyCacheFrom() }),
                remove: async (tabId: number) => { removed.push(tabId); },
            };
        },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /6 buddies/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.equal(el(dom, 'status-error').hidden, true);
    assert.deepEqual(removed, [77]);
});

test('challenge recovery keeps the working Buddy List hostname and reads only its helper', async () => {
    const navigations: { url?: string; active?: boolean }[] = [], reads: unknown[] = [];
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
        prepareChrome: chrome => {
            siteTabChrome({ onNavigate: ({ chrome: tabChrome, details }) => {
                navigations.push(details);
                void tabChrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
            } })(chrome);
            tabsOf(chrome).query = ((_query: unknown, callback: Callback) => callback([
                { id: 5, url: 'https://www.peakbagger.com/Peak.aspx?pid=1', active: true },
                { id: 6, url: 'https://peakbagger.com/report/report.aspx?r=b', active: false },
                { id: 7, url: 'https://evil.test/report/report.aspx?r=b', active: true },
            ])) as Tabs[string];
            tabsOf(chrome).sendMessage = ((tabId: number, message: unknown, callback: Callback) => {
                reads.push({ tabId, message: structuredClone(message) });
                callback({ url: 'https://peakbagger.com/report/report.aspx?r=b', cache: buddyCacheFrom() });
            }) as Tabs[string];
        },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /6 buddies/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.equal(navigations[0].url, 'chrome-extension://test-extension/options/buddy-refresh.html#origin=https%3A%2F%2Fpeakbagger.com');
    assert.equal(navigations[0].active, false);
    assert.deepEqual(reads, [{ tabId: 77, message: { type: 'BUDDY_PAGE_READ' } }]);
    assert.deepEqual(siteTab(dom).removed, [77]);
});

test('an unrelated cache update cannot complete a still-challenged helper tab', async () => {
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
        prepareChrome: chrome => {
            siteTabChrome({ onNavigate: ({ chrome: tabChrome }) => {
                void tabChrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
            } })(chrome);
            tabsOf(chrome).sendMessage = ((_tabId: number, _message: unknown, callback: Callback) => callback({
                url: 'https://www.peakbagger.com/report/report.aspx?r=b', cache: null,
            })) as Tabs[string];
        },
    });
    accelerateTimeout(dom, 8000);
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /human check/.test(el(dom, 'status-error-text').textContent));
    assert.match(el(dom, 'favorites-buddy-status').textContent, /human check/);
    assert.equal(dom.chrome._localStore[favoriteKey], undefined);
    assert.deepEqual(siteTab(dom).removed, [77]);
});

test('a helper read from another report cannot complete challenge recovery', async () => {
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
        prepareChrome: chrome => {
            siteTabChrome({ onNavigate: ({ chrome: tabChrome }) => {
                void tabChrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
            } })(chrome);
            tabsOf(chrome).sendMessage = ((_tabId: number, _message: unknown, callback: Callback) => callback({
                url: 'https://www.peakbagger.com/report/report.aspx?r=b&cid=900002', cache: buddyCacheFrom(),
            })) as Tabs[string];
        },
    });
    accelerateTimeout(dom, 8000);
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /human check/.test(el(dom, 'status-error-text').textContent));
    assert.deepEqual(siteTab(dom).removed, [77]);
});

test('a newer same-owner Buddy List clears the old challenge warning and banner', async () => {
    const dom = await loadFavoritesPage({}, {
        local: { [buddyCacheKey]: { ...buddyCacheFrom(), fetchedAt: 1 } },
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /human check/.test(el(dom, 'status-error-text').textContent));
    await dom.chrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
    await waitFor(dom, () => !/human check/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.match(el(dom, 'favorites-buddy-status').textContent, /6 buddies · updated just now$/);
    assert.equal(el(dom, 'status-error').hidden, true);
});

test('Buddy recovery leaves a newer unrelated error banner visible', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [buddyCacheKey]: { ...buddyCacheFrom(), fetchedAt: 1 } },
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /human check/.test(el(dom, 'status-error-text').textContent));
    el(dom, 'favorites-add-input').value = 'invalid';
    el(dom, 'favorites-add-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    const unrelatedError = el(dom, 'status-error-text').textContent;
    assert.match(unrelatedError, /Enter a climber id/);
    await dom.chrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
    await waitFor(dom, () => !/human check/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.equal(el(dom, 'status-error').hidden, false);
    assert.equal(el(dom, 'status-error-text').textContent, unrelatedError);
});

test('an old or different-owner cache cannot clear the failed refresh warning', async () => {
    const dom = await loadFavoritesPage({}, {
        local: { [buddyCacheKey]: { ...buddyCacheFrom(), fetchedAt: 1 } },
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => /human check/.test(el(dom, 'status-error-text').textContent));
    await dom.chrome.storage.local.set({ [buddyCacheKey]: { ...buddyCacheFrom(), entries: [], fetchedAt: 1 } });
    await waitFor(dom, () => /^0 buddies/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.match(el(dom, 'favorites-buddy-status').textContent, /human check/);
    await dom.chrome.storage.local.set({ [buddyCacheKey]: { ...buddyCacheFrom(), ownerCid: 900099 } });
    await waitFor(dom, () => /^6 buddies/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.match(el(dom, 'favorites-buddy-status').textContent, /human check/);
    assert.equal(el(dom, 'status-error').hidden, false);
});

test('a recovered Buddy List clears an obsolete import failure without performing the import', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        local: { [buddyCacheKey]: { ...buddyCacheFrom(), fetchedAt: 1 } },
        prepareWindow: window => { window.fetch = async () => pageResponse(cloudflareBody, 403); },
    });
    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => /human check/.test(el(dom, 'favorites-import-status').textContent));
    await dom.chrome.storage.local.set({ [buddyCacheKey]: buddyCacheFrom() });
    await waitFor(dom, () => /^6 buddies · updated just now$/.test(el(dom, 'favorites-import-status').textContent));
    assert.equal(el(dom, 'status-error').hidden, true);
    assert.equal(dom.chrome._favoriteMutations.length, 0);
});

test('a wedged helper tab reports the timeout, never “sign in”', async () => {
    // The signed-out error is the one the direct read produced. Repeating it
    // after the fallback merely ran out of time tells a signed-in user to sign
    // in — wrong, and nothing they can act on.
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = signedOutFetch(); },
        prepareChrome: siteTabChrome({ onNavigate: () => {} }),
    });
    accelerateTimeout(dom, 8000);

    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => !/Refreshing/.test(el(dom, 'favorites-buddy-status').textContent));
    const status = el(dom, 'favorites-buddy-status').textContent;
    assert.match(status, /took too long to return the Buddy List/i);
    assert.doesNotMatch(status, /sign in/i);
    assert.deepEqual(siteTab(dom).removed, [77], 'a timed-out helper tab is still closed');
});

test('without a helper tab available the original diagnosis still stands', async () => {
    // Nothing ran, so nothing was learned; the signed-out error is still the
    // best available explanation and must not be replaced by a timeout.
    const dom = await loadFavoritesPage({}, {
        prepareWindow: window => { window.fetch = signedOutFetch(); },
    });
    el(dom, 'favorites-refresh-buddies').click();
    await waitFor(dom, () => !/Refreshing/.test(el(dom, 'favorites-buddy-status').textContent));
    assert.match(el(dom, 'favorites-buddy-status').textContent, /sign in/i);
});



test('closing Buddy List options keeps confirmation visible and restores focus to the summary', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareWindow: window => { window.fetch = peakbaggerFetch(); },
    });
    const disclosure = dom.window.document.querySelector('.favorites-buddy-options');
    assert.equal(disclosure.open, false);
    disclosure.open = true;
    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => !el(dom, 'favorites-mirror-confirmation').hidden);
    disclosure.open = false;
    assert.equal(el(dom, 'favorites-mirror-confirmation').closest('details'), null);
    assert.equal(el(dom, 'favorites-undo-all').closest('details'), null);
    el(dom, 'favorites-mirror-cancel').click();
    assert.equal(dom.window.document.activeElement, disclosure.querySelector('summary'));
});

// Peakbagger lists the signed-in climber among their own buddies.
const buddyPageWithOwner = buddyPageFixture.replace('climber.aspx?cid=710483">Alpine, Casey', 'climber.aspx?cid=900001">Doe, Alex');
const currentBuddy = { cid: 710195, name: 'Rowan Example', addedAt: 50, source: 'manual' };
const formerBuddies = [
    { cid: 900010, name: 'Former One', addedAt: 40, source: 'buddy' },
    { cid: 900011, name: 'Former Two', addedAt: 30, source: 'buddy' },
];
const ownEntry = { cid: 900001, name: 'Alex Doe', addedAt: 20, source: 'buddy' };
const manualFavorite = { cid: 900099, name: 'Manual Favorite', addedAt: 10, source: 'manual' };
const savedBuddies = { ownerCid: 900001, fetchedAt: Date.now() - 3 * 86400000,
    entries: [{ cid: 900001, name: 'Doe, Alex' }, { cid: 710195, name: 'Example, Rowan' }] };
const reviewList = [currentBuddy, ...formerBuddies, ownEntry, manualFavorite];
const sourceFilterButton = (dom: OptionsPage, group: string) =>
    dom.window.document.querySelector(`[data-favorites-source-filter="${group}"]`);
const storedCids = (dom: OptionsPage) => dom.chrome._localStore[favoriteKey].entries.map(entry => entry.cid);
const loadReview = async (options: Parameters<typeof loadFavoritesPage>[1] = {}) => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareWindow: window => { window.fetch = async () => pageResponse(buddyPageWithOwner); },
        ...options,
        local: { [favoriteKey]: favoriteStore(reviewList), [buddyCacheKey]: savedBuddies, ...options.local },
    });
    await waitFor(dom, () => !sourceFilterButton(dom, 'former').hidden);
    return dom;
};

test('buddy tags and counts follow the current Buddy List', async () => {
    const dom = await loadReview();
    const count = (group: string) => sourceFilterButton(dom, group).querySelector('[data-favorites-source-count]').textContent;
    const tag = (cid: number) => favoriteRow(dom, cid)!.querySelector('.favorite-source-tag').textContent;
    assert.deepEqual(['all', 'buddy', 'manual', 'former'].map(count), ['5', '1', '1', '3']);
    assert.deepEqual([710195, 900010, 900001, 900099].map(tag), ['Buddy', 'Former buddy', 'You', 'Manual']);
    assert.match(sourceFilterButton(dom, 'buddy').textContent, /^\s*Buddies/);
    assert.equal(favoriteRow(dom, 900010)!.querySelector('[data-action="keep"]'), null, 'Keep belongs to the review');

    await dom.chrome.storage.local.set({ [buddyCacheKey]: { ...savedBuddies, fetchedAt: 0 } });
    await waitFor(dom, () => sourceFilterButton(dom, 'former').hidden);
    assert.deepEqual(['all', 'buddy', 'manual'].map(count), ['5', '3', '2']);
    assert.match(sourceFilterButton(dom, 'buddy').textContent, /From buddies/);
});

test('Buddy imports and the buddy count leave out your own row', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, {
        prepareWindow: window => { window.fetch = async () => pageResponse(buddyPageWithOwner); },
    });
    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => dom.chrome._localStore[favoriteKey]?.entries?.length === 5);
    assert.equal(storedCids(dom).includes(900001), false);
    assert.match(el(dom, 'favorites-buddy-status').textContent, /^5 buddies/);
    assert.equal(dom.chrome._localStore[buddyCacheKey].entries.length, 6, 'the saved report stays complete');

    el(dom, 'favorites-mirror-buddies').click();
    await waitFor(dom, () => !el(dom, 'favorites-mirror-confirmation').hidden);
    assert.match(el(dom, 'favorites-mirror-confirmation-detail').textContent, /exactly match your 5 current buddies/);
});

test('Keep turns a former buddy into a manual favorite and moves focus to the next one', async () => {
    const dom = await loadReview();
    sourceFilterButton(dom, 'former').click();
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-item'), row => row.dataset.cid),
        ['900010', '900011', '900001']);
    assert.match(el(dom, 'favorites-review-message').textContent, /not buddies of Doe, Alex now \(updated 3 days ago\)/);
    const keep = favoriteRow(dom, 900010)!.querySelector('[data-action="keep"]');
    assert.equal(keep.getAttribute('aria-label'), 'Keep Former One as a manual favorite');
    keep.focus(); keep.click();
    await waitFor(dom, () => !favoriteRow(dom, 900010));
    assert.deepEqual(lastMutation(dom), { kind: 'keep', cid: 900010 });
    assert.equal(dom.window.document.activeElement, favoriteRow(dom, 900011)!.querySelector('[data-action="keep"]'));
    assert.deepEqual(dom.chrome._localStore[favoriteKey].entries.find(entry => entry.cid === 900010),
        { ...formerBuddies[0], source: 'manual' });
});

test('former buddies are removed only after a fresh check and confirmation, and can be restored', async () => {
    let reads = 0;
    const dom = await loadReview({
        // One of them is a buddy again since the saved copy was made.
        prepareWindow: window => { window.fetch = async () => {
            reads++;
            return pageResponse(buddyPageWithOwner.replace('cid=710826">Fixture, Sol', 'cid=900011">Two, Former'));
        }; },
    });
    const active = () => dom.window.document.activeElement;
    sourceFilterButton(dom, 'former').click();
    el(dom, 'favorites-search').value = 'one';
    const remove = el(dom, 'favorites-review-remove');
    remove.focus(); remove.click(); remove.click();
    assert.equal(el(dom, 'favorites-review-message').textContent, 'Checking your Buddy List…');
    assert.equal(remove.getAttribute('aria-disabled'), 'true');
    assert.equal(active(), remove, 'checking keeps focus');
    await waitFor(dom, () => !el(dom, 'favorites-review-confirm').hidden);
    assert.equal(reads, 1);
    assert.equal(el(dom, 'favorites-review-message').textContent, "Remove 2 favorites who aren't buddies of Doe, Alex? You can undo for 6 seconds.");
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('.favorite-item'), row => row.dataset.cid),
        ['900010', '900001'], 'everyone about to be removed is listed');
    assert.equal(active(), el(dom, 'favorites-review-cancel'));

    active().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(el(dom, 'favorites-review-confirm').hidden, true);
    assert.equal(active(), remove);
    assert.equal(storedCids(dom).length, 5);

    remove.click();
    await waitFor(dom, () => !el(dom, 'favorites-review-confirm').hidden);
    const confirm = el(dom, 'favorites-review-confirm');
    confirm.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 2 }));
    assert.equal(storedCids(dom).length, 5, 'the second half of a double-click does not confirm');
    confirm.focus(); confirm.click(); confirm.click();
    await waitFor(dom, () => !el(dom, 'favorites-review-undo').hidden);
    assert.deepEqual(storedCids(dom), [710195, 900011, 900099], 'current buddies and manual favorites stay');
    assert.equal(el(dom, 'favorites-review-message').textContent, '2 favorites removed');
    assert.equal(active(), el(dom, 'favorites-review-undo'));
    assert.equal(el(dom, 'favorites-undo-all').hidden, true, 'Undo appears once');
    assert.equal(sourceFilterButton(dom, 'former').hidden, false, 'the selected filter stays put');

    sourceFilterButton(dom, 'all').click();
    assert.equal(el(dom, 'favorites-undo-all').hidden, true);
    assert.equal(el(dom, 'favorites-review-undo').hidden, false, 'Undo stays put under the other filters');
    el(dom, 'favorites-review-undo').click(); el(dom, 'favorites-review-undo').click();
    await waitFor(dom, () => storedCids(dom).length === 5 && el(dom, 'favorites-review').hidden);
    assert.equal(el(dom, 'status-error').hidden, true, 'a second Undo press is ignored');
    assert.deepEqual(dom.chrome._localStore[favoriteKey].entries, reviewList);
});

test('a failed check or save removes nobody from the former-buddy review', async () => {
    let status = 500;
    const dom = await loadReview({
        prepareWindow: window => { window.fetch = async () => pageResponse(status === 200 ? buddyPageWithOwner : '', status); },
    });
    sourceFilterButton(dom, 'former').click();
    el(dom, 'favorites-review-remove').click();
    await waitFor(dom, () => el(dom, 'favorites-review-message').querySelector('a'));
    assert.equal(el(dom, 'favorites-review-confirm').hidden, true);
    assert.equal(el(dom, 'favorites-review-remove').getAttribute('aria-disabled'), 'false');

    status = 200;
    el(dom, 'favorites-review-remove').click();
    await waitFor(dom, () => !el(dom, 'favorites-review-confirm').hidden);
    const nativeSet = dom.chrome.storage.local.set;
    dom.chrome.storage.local.set = async () => { throw new Error('storage unavailable'); };
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => /Couldn't update favorites/.test(el(dom, 'status-error-text').textContent));
    dom.chrome.storage.local.set = nativeSet;
    assert.equal(storedCids(dom).length, 5);
    await waitFor(dom, () => el(dom, 'favorites-review-confirm').getAttribute('aria-disabled') === 'false');
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => storedCids(dom).length === 2);
});

test('a favorite added in another tab survives a former-buddy removal under review', async () => {
    const dom = await loadReview();
    const concurrent = { cid: 900100, name: 'Other Tab', addedAt: 60, source: 'manual' };
    sourceFilterButton(dom, 'former').click();
    el(dom, 'favorites-review-remove').click();
    await waitFor(dom, () => !el(dom, 'favorites-review-confirm').hidden);
    await dom.chrome.storage.local.set({ [favoriteKey]: favoriteStore([concurrent, ...reviewList]) });
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => /changed in another tab/i.test(el(dom, 'status-error-text').textContent));
    await waitFor(dom, () => el(dom, 'favorites-review-confirm').getAttribute('aria-disabled') === 'false');
    assert.equal(storedCids(dom).length, 6);
    el(dom, 'favorites-review-confirm').click();
    await waitFor(dom, () => storedCids(dom).length === 3);
    assert.deepEqual(storedCids(dom), [900100, 710195, 900099]);
});

test('Sync adds new buddies, offers the review and undoes only what it added', async () => {
    const dom = await loadReview();
    const sync = el(dom, 'favorites-sync-buddies'), status = el(dom, 'favorites-import-status');
    const review = el(dom, 'favorites-sync-review'), undo = el(dom, 'favorites-sync-undo');
    const active = () => dom.window.document.activeElement;
    assert.equal(status.textContent, '1 buddy · updated 3 days ago', 'the row says how old the saved list is');
    assert.equal(review.hidden && undo.hidden, true);

    const mutations = dom.chrome._favoriteMutations.length;
    sync.focus(); sync.click(); sync.click();
    await waitFor(dom, () => !undo.hidden);
    assert.equal(dom.chrome._favoriteMutations.length, mutations + 1, 'a second press is ignored');
    assert.equal(active(), sync, 'syncing keeps focus');
    assert.equal(status.textContent, "4 buddies added. 3 favorites aren't buddies now.");
    assert.equal(storedCids(dom).length, 9);
    assert.ok(reviewList.every(entry => storedCids(dom).includes(entry.cid)), 'sync removes nobody');
    assert.equal(el(dom, 'favorites-undo-all').hidden, true, 'Undo appears once');

    undo.focus(); undo.click(); undo.click();
    await waitFor(dom, () => storedCids(dom).length === 5 && undo.hidden);
    assert.deepEqual(dom.chrome._localStore[favoriteKey].entries, reviewList);
    assert.equal(active(), sync, 'focus does not fall off the page with Undo');
    assert.equal(status.textContent, '5 buddies · updated just now');
    assert.equal(el(dom, 'status-error').hidden, true);

    sync.click();
    await waitFor(dom, () => !review.hidden);
    review.click();
    assert.equal(sourceFilterButton(dom, 'former').getAttribute('aria-pressed'), 'true');
    assert.equal(active(), sourceFilterButton(dom, 'former'));
    assert.equal(el(dom, 'favorites-review').hidden, false);
});

test('Up to date is not claimed once a synced buddy is removed', async () => {
    const dom = await loadFavoritesPage({ favoritesSource: 'custom' }, { prepareWindow: window => { window.fetch = peakbaggerFetch(); } });
    const sync = el(dom, 'favorites-sync-buddies'), status = el(dom, 'favorites-import-status');
    sync.click();
    await waitFor(dom, () => status.textContent === '6 buddies added.');
    sync.click();
    await waitFor(dom, () => status.textContent === 'Up to date with your 6 buddies.');
    assert.equal(el(dom, 'favorites-sync-undo').hidden, true, 'the earlier Undo does not outlive its message');
    const entries = dom.chrome._localStore[favoriteKey].entries;
    await dom.chrome.storage.local.set({ [favoriteKey]: favoriteStore(entries.slice(1)) });
    await waitFor(dom, () => status.textContent === '6 buddies · updated just now');
});

test('a sync that fails or finds another account changes nobody', async () => {
    let respond = () => pageResponse('', 500);
    const dom = await loadReview({ prepareWindow: window => { window.fetch = async () => respond(); } });
    const sync = el(dom, 'favorites-sync-buddies'), status = el(dom, 'favorites-import-status');
    sync.click();
    await waitFor(dom, () => /temporarily unavailable/.test(status.textContent));
    assert.equal(status.querySelector('a').textContent, 'Open Buddy List');

    respond = () => pageResponse(buddyPageFixture.replaceAll('900001', '900050'));
    sync.click();
    await waitFor(dom, () => /now signed in as climber #900050/.test(status.textContent));
    assert.equal(dom.chrome._favoriteMutations.length, 0);
    assert.deepEqual(dom.chrome._localStore[favoriteKey].entries, reviewList);

    sync.click();
    await waitFor(dom, () => /added\./.test(status.textContent));
    assert.equal(storedCids(dom).length, 10, 'a second press accepts the new account');
});

test('Sync undo keeps edits made during and after the sync', async () => {
    const other = { cid: 900100, name: 'Other Tab', addedAt: 60, source: 'manual' };
    const during = { cid: 710826, name: 'Added By Hand', addedAt: 61, source: 'manual' };
    let addedByHand = false;
    const dom = await loadReview({
        prepareChrome: chrome => {
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            Object.defineProperty(chrome.runtime, 'sendMessage', { configurable: true, value: async (message: StubMessage) => {
                if ((message as { mutation?: { kind?: string } })?.mutation?.kind === 'merge-buddies' && !addedByHand) {
                    addedByHand = true;
                    await chrome.storage.local.set({ [favoriteKey]: favoriteStore([during, ...reviewList]) });
                }
                return send(message);
            } });
        },
    });
    const undo = el(dom, 'favorites-sync-undo'), status = el(dom, 'favorites-import-status');
    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => !undo.hidden);
    assert.match(status.textContent, /^3 buddies added\./);
    assert.equal(undo.getAttribute('aria-label'), 'Undo adding 3 buddies');
    const synced = dom.chrome._localStore[favoriteKey].entries;
    await dom.chrome.storage.local.set({ [favoriteKey]: favoriteStore([other, ...synced.filter(entry => entry.cid !== manualFavorite.cid)]) });
    await waitFor(dom, () => favoriteRow(dom, other.cid));
    undo.click();
    await waitFor(dom, () => undo.hidden);
    assert.equal(el(dom, 'status-error').hidden, true);
    assert.deepEqual(storedCids(dom), [900100, 710826, 710195, 900010, 900011, 900001]);
});

test('an ignored buddy is left out of a sync without blocking the others', async () => {
    const dom = await loadReview({ local: { bpbIgnoredClimbers: { schemaVersion: 1, revision: 1,
        entries: [{ cid: 710826, name: 'Ignored Buddy', addedAt: 1 }] } } });
    const status = el(dom, 'favorites-import-status');
    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => /added/.test(status.textContent));
    assert.equal(status.textContent, "3 buddies added. 1 ignored buddy not added. 3 favorites aren't buddies now.");
    assert.equal(storedCids(dom).includes(710826), false);
});

test('a failed sync message clears once another Buddy List load succeeds', async () => {
    let ok = false;
    const dom = await loadReview({ prepareWindow: window => { window.fetch = async () => ok ? pageResponse(buddyPageWithOwner) : pageResponse('', 500); } });
    const status = el(dom, 'favorites-import-status');
    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => /temporarily unavailable/.test(status.textContent));
    ok = true;
    sourceFilterButton(dom, 'former').click();
    el(dom, 'favorites-review-remove').click();
    await waitFor(dom, () => status.textContent === '5 buddies · updated just now');
});

test('syncing a buddy whose removal can still be undone drops that Undo', async () => {
    const dom = await loadReview();
    favoriteRow(dom, currentBuddy.cid)!.querySelector('[data-action="delete"]').click();
    await waitFor(dom, () => !storedCids(dom).includes(currentBuddy.cid));
    el(dom, 'favorites-sync-buddies').click();
    await waitFor(dom, () => storedCids(dom).includes(currentBuddy.cid));
    await waitFor(dom, () => !/Favorite removed/.test(el(dom, 'favorites-list').textContent));
});

test('switching to the Buddy List during a sync leaves the custom list alone', async () => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const dom = await loadReview({ prepareWindow: window => { window.fetch = async () => { await gate; return pageResponse(buddyPageWithOwner); }; } });
    el(dom, 'favorites-sync-buddies').click();
    const radio = dom.window.document.querySelector('input[name="favorites-source"][value="buddies"]') as HTMLInputElement;
    radio.checked = true;
    radio.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await waitFor(dom, () => el(dom, 'favorites-custom-panel').hidden);
    release();
    await waitFor(dom, () => /updated just now/.test(el(dom, 'favorites-import-status').textContent));
    assert.equal(dom.chrome._favoriteMutations.length, 0);
});

test('an account change or an unreadable report never leads to a removal prompt', async () => {
    const otherAccount = buddyPageFixture.replaceAll('900001', '900050');
    const noRows = buddyPageFixture.replace(/climber\.aspx\?cid=71/g, 'unknown.aspx?cid=71');
    for (const [body, message] of [[otherAccount, /now signed in as climber #900050/], [noRows, /./]] as const) {
        const dom = await loadReview({ prepareWindow: window => { window.fetch = async () => pageResponse(body); } });
        sourceFilterButton(dom, 'former').click();
        el(dom, 'favorites-review-remove').click();
        await waitFor(dom, () => el(dom, 'favorites-review-remove').getAttribute('aria-disabled') === 'false');
        assert.equal(el(dom, 'favorites-review-confirm').hidden, true);
        assert.match(el(dom, 'favorites-review-message').textContent, message);
        assert.doesNotMatch(el(dom, 'favorites-review-message').textContent, /^Added from/);
        assert.equal(storedCids(dom).length, 5);
        if (body !== otherAccount) continue;
        el(dom, 'favorites-review-remove').click();
        await waitFor(dom, () => !el(dom, 'favorites-review-confirm').hidden);
        assert.match(el(dom, 'favorites-review-message').textContent, /aren't buddies of climber #900050/, 'the prompt names the account');
    }
});

test('an open removal prompt closes when the people it covers change', async () => {
    const dom = await loadReview();
    sourceFilterButton(dom, 'former').click();
    el(dom, 'favorites-review-remove').click();
    await waitFor(dom, () => !el(dom, 'favorites-review-confirm').hidden);
    await dom.chrome.storage.local.set({ [buddyCacheKey]: { ...savedBuddies, fetchedAt: Date.now(), entries: savedBuddies.entries.slice(0, 1) } });
    await dom.chrome.storage.local.set({ [favoriteKey]: favoriteStore([...reviewList, { ...formerBuddies[0], cid: 900012 }]) });
    await waitFor(dom, () => el(dom, 'favorites-review-confirm').hidden);
    assert.match(el(dom, 'favorites-review-message').textContent, /Your lists changed/);
    el(dom, 'favorites-review-confirm').click();
    assert.equal(storedCids(dom).length, 6);
});

test('a later successful Buddy List read clears the review error', async () => {
    const dom = await loadReview({ prepareWindow: window => { window.fetch = async () => pageResponse('', 500); } });
    sourceFilterButton(dom, 'former').click();
    el(dom, 'favorites-review-remove').click();
    await waitFor(dom, () => el(dom, 'favorites-review-message').querySelector('a'));
    await dom.chrome.storage.local.set({ [buddyCacheKey]: { ...savedBuddies, fetchedAt: Date.now() + 1000 } });
    await waitFor(dom, () => /^Added from buddies/.test(el(dom, 'favorites-review-message').textContent));
});

test('Keep does not claim success for a favorite removed in another tab', async () => {
    const dom = await loadReview();
    sourceFilterButton(dom, 'former').click();
    const keep = favoriteRow(dom, 900010)!.querySelector('[data-action="keep"]');
    dom.chrome._localStore[favoriteKey] = favoriteStore([currentBuddy]) as never;
    keep.click();
    await waitFor(dom, () => /Former One is no longer in your favorites/.test(el(dom, 'status-error-text').textContent));
});

test('Remove all waits while another Buddy List action is loading', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const dom = await loadReview({ prepareWindow: window => { window.fetch = async () => { await gate; return pageResponse(buddyPageWithOwner); }; } });
    sourceFilterButton(dom, 'former').click();
    el(dom, 'favorites-mirror-buddies').click();
    assert.equal(el(dom, 'favorites-review-remove').getAttribute('aria-disabled'), 'true');
    el(dom, 'favorites-review-remove').click();
    release();
    await waitFor(dom, () => !el(dom, 'favorites-mirror-confirmation').hidden);
    assert.equal(el(dom, 'favorites-review-confirm').hidden, true, 'one destructive prompt at a time');
});
