// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Fixture-based tests for the Ascent Beta Filter content script.
// Run with: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fireTrustedEvent, loadPage, loadPageWithBar, PAGE_FIXTURES, waitFor } from '../helpers/fixture-page.mts';
import type { TrustedAction } from '../helpers/fixture-dom.mts';
import { postbackListHtml } from '../helpers/postback-list.mts';
import type { LoadedPage, LoadPageOptions } from '../helpers/fixture-page.mts';
import type { PageElement, StubMessage } from '../helpers/page-types.mts';

type Dom = LoadedPage;
type Row = HTMLTableRowElement;
type BuddyRead = { url?: string; cache: { ownerCid: number; entries: unknown[] } | null };
type MessageListener = (message: unknown, sender: unknown, reply: (value: BuddyRead) => void) => unknown;
const captureMessageListeners = (page: Dom, listeners: MessageListener[]) => {
    (page.chrome.runtime.onMessage as { addListener: (listener: MessageListener) => void })
        .addListener = listener => { listeners.push(listener); };
};

const FAVORITES_KEY = 'bpbFavoriteClimbers';
const BUDDY_CACHE_KEY = 'bpbBuddyCache';
const SMALL = '1039-default-full-columns.html';
const SMALL_URL = 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039';
const smallFixture = await readFile(new URL('../fixtures/peakascents/1039-default-full-columns.html', import.meta.url), 'utf8');
const buddyFixture = await readFile(new URL('../fixtures/pages/report-buddy-list.html', import.meta.url), 'utf8');
const customCids = [...new Set([...smallFixture.matchAll(/climber\.aspx\?cid=(\d+)/gi)].map(match => Number(match[1])))].slice(0, 2);
const favoriteStore = (cids: number[]) => ({
    schemaVersion: 1,
    entries: cids.map((cid, index) => ({ cid, name: `Favorite ${index + 1}`, addedAt: index + 1, source: 'manual' })),
});

const bar = (dom: Dom) => dom.window.document.getElementById('pbaf-bar');
const table = (dom: Dom) => dom.window.document.querySelector<HTMLTableElement>('table.gray');
const status = (dom: Dom) => dom.window.document.querySelector('.pbaf-status').textContent;
const chip = (dom: Dom, label: string): PageElement =>
    [...dom.window.document.querySelectorAll('.pbaf-chip')]
        .find(c => c.querySelector('.pbaf-chip-label')?.textContent === label)!;
const chipCount = (dom: Dom, label: string) => chip(dom, label).querySelector('.pbaf-count').textContent;
const filterLabels = (dom: Dom) => [...bar(dom).querySelectorAll('.pbaf-chip-label')]
    .map(label => label.textContent);
const filterKeys = (dom: Dom) => [...bar(dom).querySelectorAll<HTMLElement>('.pbaf-filter-item')]
    .map(item => item.dataset.filterKey);

// Same row classification the content script uses: table.rows skips rows of
// nested icon tables; >1 cells excludes year-separator and stray empty rows.
const dataRows = (dom: Dom): Row[] => [...table(dom).rows].filter(r => r.cells.length > 1 && r.cells[0].tagName === 'TD');
const visibleRows = (dom: Dom) => dataRows(dom).filter(r => r.style.display === '');
const sectionRows = (dom: Dom) => [...table(dom).rows].filter(r => r.cells.length === 1 && !(r.parentElement as HTMLElement).dataset.bpbEmpty);
const rowCid = (row: Row) => {
    const anchor = row.querySelector<HTMLAnchorElement>('a[href*="climber.aspx?cid="]');
    return anchor ? Number(new URL(anchor.href).searchParams.get('cid')) : null;
};
const rowHasTripReport = (row: Row) => /^TR-\d+/.test(row.cells[4]!.textContent.trim());
const rowHasGps = (row: Row) => !!row.cells[3]!.querySelector('img');
const rowHasLink = (row: Row) => !!row.cells[11]!.querySelector('a[href]');
const defaultBetaRows = (dom: Dom) => dataRows(dom).filter(row =>
    rowHasTripReport(row) || rowHasGps(row) || rowHasLink(row));
const dateTexts = (dom: Dom) => dataRows(dom).map(r => r.cells[1]!.textContent.trim());
const sectionLabels = (dom: Dom) => sectionRows(dom).map(r => r.textContent.trim());
const monthSelect = (dom: Dom) => bar(dom).querySelector<HTMLSelectElement>('.pbaf-month select');
const resetButton = (dom: Dom) => bar(dom).querySelector<HTMLButtonElement>('.pbaf-reset');
const assertResetPlacement = (dom: Dom) => {
    const reset = resetButton(dom);
    const label = bar(dom).querySelector('.pbaf-label').getBoundingClientRect();
    const box = reset.getBoundingClientRect();
    assert.ok(box.left >= label.right && box.left - label.right <= 12 && box.top < label.bottom && box.bottom > label.top,
        'Reset filters stays beside the Beta filter label on the first line');
    assert.equal(bar(dom).querySelector('button, select, input, a'), reset, 'Reset leads the toolbar in keyboard order');
};
const chooseMonth = (dom: Dom, label: string) => {
    const select = monthSelect(dom);
    const option = [...select.options].find(item => item.label === label);
    assert.ok(option, `missing ascent month option ${label}`);
    select.value = option.value;
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
};
const tableSortControl = (dom: Dom, label: string): PageElement =>
    [...dom.window.document.querySelectorAll('.pbaf-table-sort')]
        .find(control => control.firstChild?.textContent?.trim() === label)!;
const sortControl = (dom: Dom) => tableSortControl(dom, 'Ascent Date');
const arrow = (dom: Dom): PageElement => sortControl(dom).querySelector('.pbaf-sort-arrow');
const rememberFilterState = (page: Dom, patch: Record<string, unknown> = {}) => page.window.localStorage.setItem(
    'pbAscentBetaFilter.v1',
    JSON.stringify({ beta: false, tr: false, minWords: 1, gps: false, link: false, fav: false, ...patch })
);

test('a first visit preserves every host row until the user chooses a filter', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const rows = dataRows(dom);
    const betaRows = defaultBetaRows(dom);
    const tripReportCount = rows.filter(rowHasTripReport).length;
    const gpsCount = rows.filter(rowHasGps).length;
    const linkCount = rows.filter(rowHasLink).length;

    assert.ok(rows.length > 0 && betaRows.length > 0);
    assert.equal(chipCount(dom, 'Has beta'), String(betaRows.length));
    assert.equal(chipCount(dom, 'Trip report'), String(tripReportCount));
    assert.equal(chipCount(dom, 'GPS track'), String(gpsCount));
    assert.equal(chipCount(dom, 'Link'), String(linkCount));

    assert.equal(status(dom), `${rows.length} ascents`);
    assert.equal(visibleRows(dom).length, rows.length);
    assert.ok([...bar(dom).querySelectorAll('.pbaf-chip')]
        .every(control => control.getAttribute('aria-pressed') === 'false'));
    const reset = resetButton(dom);
    assertResetPlacement(dom);
    assert.equal(reset.textContent, 'Reset filters');
    assert.ok(reset.getBoundingClientRect().height >= 24);
    assert.equal(reset.getAttribute('aria-disabled'), 'true');
    const before = dom.window.localStorage.getItem('pbAscentBetaFilter.v1');
    reset.click();
    assert.equal(dom.window.localStorage.getItem('pbAscentBetaFilter.v1'), before, 'idle reset makes no writes');
    assert.ok(sectionRows(dom).every(r => r.style.display === ''));

    chip(dom, 'Has beta').click();
    assert.equal(status(dom), `Showing ${betaRows.length} of ${rows.length} ascents`);
    assert.equal(visibleRows(dom).length, betaRows.length);
    assert.ok(sectionRows(dom).some(r => r.style.display === 'none'));
    dom.window.document.querySelector('.pbaf-reset').click();
    assert.equal(visibleRows(dom).length, rows.length);
    assert.equal(status(dom), `${rows.length} ascents`);
    assert.ok(sectionRows(dom).every(r => r.style.display === ''));
});

test('ascent month ranges use displayed months across years and keep undated rows only under All months', async () => {
    const dates = [
        '2023-12-31', '2024-01', '(2024-02-29 a)', '2024-03-01', '2024-4-9', '(2024-05)',
        '1915-06 09', '2024-07-01 b', '2024-08-31', '2024-09', '2024-10-01', '2024-11-30',
        '2024', '1941 l', '2024-00', '2024-13', '2024-123', '(Unknown)',
    ];
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL, prepare: page => {
        dataRows(page).forEach((row, index) => { row.cells[1]!.textContent = dates[index] ?? 'Unknown'; });
    } });
    const rows = dataRows(dom);
    const select = monthSelect(dom);
    assert.equal(select.labels[0]!.firstChild!.textContent, 'Ascent month');
    assert.equal(select.selectedOptions[0]!.label, 'All months');
    assert.equal(visibleRows(dom).length, rows.length);
    for (const [index, label] of ['Dec–Feb', 'Mar–May', 'Jun–Aug', 'Sep–Nov'].entries()) {
        chooseMonth(dom, label);
        assert.deepEqual(visibleRows(dom).map(row => row.cells[1]!.textContent), dates.slice(index * 3, index * 3 + 3));
        assert.equal(status(dom), `Showing 3 of ${rows.length} ascents`);
        assert.equal(resetButton(dom).getAttribute('aria-disabled'), 'false');
    }
    chooseMonth(dom, 'February');
    assert.deepEqual(visibleRows(dom).map(row => row.cells[1]!.textContent), [dates[2]]);
    chooseMonth(dom, 'All months');
    assert.equal(visibleRows(dom).length, rows.length);
    assert.equal(resetButton(dom).getAttribute('aria-disabled'), 'true');
});

test('ascent month combines with GPS and sorting, and full-list recovery preserves the selection', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const all = dataRows(dom).length;
    chooseMonth(dom, 'Sep–Nov');
    chip(dom, 'GPS track').click();
    const dates = () => visibleRows(dom).map(row => row.cells[1]!.textContent.trim());
    assert.deepEqual(dates(), ['2019-11-02', '2024-09-22']);
    sortControl(dom).click();
    assert.deepEqual(dates(), ['2024-09-22', '2019-11-02']);
    assert.deepEqual(sectionRows(dom).filter(row => !row.style.display).map(row => row.textContent.trim()), ['2024', '2019']);
    chooseMonth(dom, 'December');
    assert.equal(visibleRows(dom).length, 0);
    assert.ok(sectionRows(dom).every(row => row.style.display === 'none'));
    utility(dom, 'View full list').click();
    assert.equal(visibleRows(dom).length, all);
    utility(dom, 'Restore filters').click();
    assert.equal(visibleRows(dom).length, 0);
    assert.equal(monthSelect(dom).selectedOptions[0]!.label, 'December');
    bar(dom).querySelector('.pbaf-reset').click();
    assert.equal(monthSelect(dom).selectedOptions[0]!.label, 'All months');
    assert.equal(visibleRows(dom).length, all);
    assert.equal(JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!).month, '');
});

test('personal lists restore the month, locate a moved date column and never apply a missing control', async () => {
    const peak = await loadPageWithBar(SMALL, { url: SMALL_URL });
    chooseMonth(peak, 'Dec–Feb');
    const saved = peak.window.localStorage.getItem('pbAscentBetaFilter.v1')!;
    const personal = await loadPageWithBar('climber-ascents.html', {
        fixtures: PAGE_FIXTURES, url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=40786',
        prepare: page => {
            page.window.localStorage.setItem('pbAscentBetaFilter.v1', saved);
            dataRows(page)[0]!.cells[1]!.textContent = '2024-09-01';
            for (const row of table(page).rows) if (row.cells.length > 1) row.prepend(row.cells[1]!);
        },
    });
    assert.equal(monthSelect(personal).selectedOptions[0]!.label, 'Dec–Feb');
    assert.equal(status(personal), 'Showing 37 of 38 ascents');
    chooseMonth(personal, 'September');
    assert.deepEqual(visibleRows(personal).map(row => row.cells[0]!.textContent), ['2024-09-01']);
    const missing = await loadPageWithBar(SMALL, { url: SMALL_URL,
        settings: { betaPeakFilterOrder: ['fav', 'gps', 'tr', 'link', 'month', 'beta'] },
        prepare: page => {
            page.window.localStorage.setItem('pbAscentBetaFilter.v1', saved);
            for (const row of table(page).rows) if (row.cells.length > 1) row.deleteCell(1);
        },
    });
    assert.equal(monthSelect(missing), null);
    assert.equal(visibleRows(missing).length, dataRows(missing).length);
    assert.equal(resetButton(missing).getAttribute('aria-disabled'), 'true');
    chip(missing, 'GPS track').click();
    resetButton(missing).click();
    assert.equal(JSON.parse(missing.window.localStorage.getItem('pbAscentBetaFilter.v1')!).month, 'dec-feb');
    chip(missing, 'Has beta').dispatchEvent(new missing.window.KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true }));
    assert.deepEqual(filterKeys(missing), ['fav', 'gps', 'tr', 'beta', 'link']);
    assert.equal(bar(missing).querySelector('.pbaf-order-status').textContent, 'Has beta moved to position 4 of 5.');
    assert.deepEqual(JSON.parse(missing.window.localStorage.getItem('pbAscentBetaFilter.v1')!).peakOrder,
        ['fav', 'gps', 'tr', 'beta', 'month', 'link']);
});

test('a remembered pre-change filter state still applies on the next visit', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        prepare: page => page.window.localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({
            beta: true, tr: false, minWords: 1, gps: false, link: false
        }))
    });
    const expected = defaultBetaRows(dom).length;

    assert.equal(chip(dom, 'Has beta').getAttribute('aria-pressed'), 'true');
    assert.equal(visibleRows(dom).length, expected);
    assert.equal(status(dom), `Showing ${expected} of ${dataRows(dom).length} ascents`);
});

test('malformed remembered filter types fail to the all-off first-use state', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        prepare: page => page.window.localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({
            beta: 'false', tr: 1, minWords: '100', gps: null, link: {}, fav: [],
            peakOrder: ['beta', 'beta'], personalOrder: ['link'], month: '13',
        }))
    });

    assert.equal(visibleRows(dom).length, dataRows(dom).length);
    assert.equal(status(dom), `${dataRows(dom).length} ascents`);
    assert.ok([...bar(dom).querySelectorAll('.pbaf-chip')]
        .every(control => control.getAttribute('aria-pressed') === 'false'));
    assert.equal(dom.window.document.querySelector('.pbaf-words input').value, '1');
    assert.equal(monthSelect(dom).selectedOptions[0]!.label, 'All months');
    assert.deepEqual(filterLabels(dom), ['Climbing buddies', 'GPS track', 'Trip report', 'Link', 'Has beta']);
});

test('the ascent table stays concealed until remembered settings and row state reconcile', async () => {
    let releaseSettings!: () => void;
    const settingsGate = new Promise<void>(resolve => { releaseSettings = resolve; });
    const dom = await loadPage(SMALL, {
        url: SMALL_URL,
        settings: { betaSortDateDesc: true },
        prepare: page => {
            rememberFilterState(page, { beta: true });
            const nativeGet = page.chrome.storage.sync.get;
            page.chrome.storage.sync.get = async (...args) => {
                await settingsGate;
                return nativeGet(...args);
            };
        }
    });
    await waitFor(dom, () => table(dom).style.getPropertyValue('visibility') === 'hidden');
    assert.equal(bar(dom), null, 'the table must not paint before the filter bar has authoritative settings');

    releaseSettings();
    await waitFor(dom, () => bar(dom) && table(dom).style.getPropertyValue('visibility') !== 'hidden');
    assert.equal(visibleRows(dom).length, defaultBetaRows(dom).length);
    assert.equal(new dom.window.URL(dom.window.location.href).searchParams.get('sort'), 'ascentdated');
});

test('filter chips prioritize climbers and direct Has beta configuration to Settings', async () => {
    const messages: StubMessage[] = [];
    const dom = await loadPageWithBar('1039-default-full-columns.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039',
        prepare: page => {
            page.chrome.runtime.sendMessage = async message => {
                messages.push(message);
                return message.type === 'TRUSTED_ACTION_ISSUE'
                    ? { ok: true, token: `activation-${messages.length}` }
                    : { ok: true };
            };
        },
    });

    assert.equal(bar(dom).querySelector('.pbaf-divider'), null);
    assert.deepEqual(filterLabels(dom), ['Climbing buddies', 'GPS track', 'Trip report', 'Link', 'Has beta']);
    assert.match(chip(dom, 'Has beta').getAttribute('aria-description') ?? '', /Drag to reorder/);
    assert.match(chip(dom, 'Has beta').getAttribute('aria-keyshortcuts') ?? '', /Alt\+ArrowLeft/);
    const settingsLink = bar(dom).querySelector('.pbaf-settings-link');
    assert.equal(settingsLink.textContent, 'Change what “Has beta” means →');
    assert.equal(settingsLink.tagName, 'BUTTON');
    assert.equal(settingsLink.type, 'button');
    assert.doesNotMatch(bar(dom).textContent, /Counts trip report/i);

    settingsLink.click();
    await new Promise(resolve => dom.window.setTimeout(resolve, 20));
    assert.deepEqual(messages, [], 'a synthetic host-page click remains inert');

    await fireTrustedEvent(settingsLink);
    await waitFor(dom, () => messages.length === 2);
    assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
        { type: 'TRUSTED_ACTION_ISSUE', action: 'beta-settings', generation: 'beta-1' },
        {
            type: 'OPEN_BETA_SETTINGS',
            generation: 'beta-1',
            activationToken: 'activation-1',
            disposition: 'foreground-tab',
        },
    ]);
});

// Messages already sent when each click finished dispatching. The listener
// is added after the filter's own, so it shows what the activation sent
// synchronously inside that click, independent of when automation returns.
const messagesAtClick = (link: Element, messages: StubMessage[]) => {
    const counts: number[] = [];
    link.addEventListener('click', () => { counts.push(messages.length); });
    return counts;
};

// A filter page whose worker issues trusted-action tokens, and real input
// that activates the Has-beta Settings link.
const loadSettingsLink = async () => {
    const messages: StubMessage[] = [];
    const dom = await loadPageWithBar('1039-default-full-columns.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039',
        prepare: page => {
            page.chrome.runtime.sendMessage = async message => {
                messages.push(message);
                return message.type === 'TRUSTED_ACTION_ISSUE'
                    ? { ok: true, token: `activation-${messages.length}` }
                    : { ok: true };
            };
        },
    });
    const settingsLink = bar(dom).querySelector('.pbaf-settings-link');
    const activate = async (action: TrustedAction) => {
        const before = messages.length;
        await fireTrustedEvent(settingsLink, action);
        await waitFor(dom, () => messages.length === before + 2);
        // Leave the page a moment before the next input, as a person would:
        // the browser runs queued input ahead of the zero-delay timer that
        // ends keyboard-click suppression.
        await new Promise(resolve => dom.window.setTimeout(resolve, 50));
        return messages.at(-1)!;
    };
    return { dom, messages, settingsLink, activate };
};

test('trusted Settings activations preserve background-tab and new-window intent', async () => {
    const { activate } = await loadSettingsLink();
    assert.equal((await activate({ type: 'click', modifiers: ['ControlOrMeta'] })).disposition, 'background-tab');
    assert.equal((await activate({ type: 'click', modifiers: ['Meta'] })).disposition, 'background-tab');
    assert.equal((await activate({ type: 'click', modifiers: ['Shift'] })).disposition, 'new-window');
    assert.equal((await activate({ type: 'press', key: 'Shift+Enter' })).disposition, 'new-window');
    // A keyboard-generated click (detail 0) opens in the foreground.
    assert.equal((await activate({ type: 'press', key: 'Enter' })).disposition, 'foreground-tab');
});

test('a trusted middle click opens Settings in a background tab', {
    skip: /Firefox\//.test(navigator.userAgent) && 'Playwright\'s Firefox dispatches no auxclick for a middle click',
}, async () => {
    const { activate } = await loadSettingsLink();
    assert.equal((await activate({ type: 'click', button: 'middle' })).disposition, 'background-tab');
});

test('modifier key presses cannot swallow trusted Settings pointer clicks while timers are delayed', async () => {
    const messages: StubMessage[] = [];
    const dom = await loadPageWithBar('1039-default-full-columns.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039',
        prepare: page => {
            page.chrome.runtime.sendMessage = async message => {
                messages.push(message);
                return message.type === 'TRUSTED_ACTION_ISSUE'
                    ? { ok: true, token: `activation-${messages.length}` }
                    : { ok: true };
            };
        },
    });
    const settingsLink = bar(dom).querySelector('.pbaf-settings-link');
    const nativeTimeout = dom.window.setTimeout.bind(dom.window);
    const delayed: (() => void)[] = [];
    dom.window.setTimeout = ((callback: (...values: unknown[]) => void, delay?: number, ...args: unknown[]) => delay === 0
        ? delayed.push(() => callback(...args))
        : nativeTimeout(callback, delay, ...args)) as typeof setTimeout;
    const clicks = messagesAtClick(settingsLink, messages);
    for (const [key, disposition] of [
        ['ControlOrMeta', 'background-tab'],
        ['Meta', 'background-tab'],
        ['Shift', 'new-window'],
    ] as const) {
        const before = messages.length, clicked = clicks.length;
        await fireTrustedEvent(settingsLink, { type: 'press', key });
        assert.equal(messages.length, before, 'a modifier key alone must not open Settings');
        await fireTrustedEvent(settingsLink, { type: 'click', modifiers: [key] });
        await waitFor(dom, () => clicks.length > clicked);
        // Zero-delay timers stay held, so the activation cannot depend on them.
        assert.ok(clicks[clicked]! > before, `${key} must not suppress the pointer activation`);
        assert.equal(messages[before]?.type, 'TRUSTED_ACTION_ISSUE');
        await waitFor(dom, () => messages.length === before + 2);
        assert.equal(messages.at(-1)!.disposition, disposition);
        for (const callback of delayed.splice(0)) callback();
    }
});

test('modified keyboard activation suppresses only its default click and preserves a subsequent pointer action', async () => {
    const messages: StubMessage[] = [];
    const dom = await loadPageWithBar('1039-default-full-columns.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039',
        prepare: page => {
            page.chrome.runtime.sendMessage = async message => {
                messages.push(message);
                return message.type === 'TRUSTED_ACTION_ISSUE'
                    ? { ok: true, token: `activation-${messages.length}` }
                    : { ok: true };
            };
        },
    });
    const settingsLink = bar(dom).querySelector('.pbaf-settings-link');
    const nativeTimeout = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = ((callback: (...values: unknown[]) => void, delay?: number, ...args: unknown[]) => delay === 0
        ? 0 : nativeTimeout(callback, delay, ...args)) as typeof setTimeout;
    // The keyboard activation cancels the key press's own click, so the
    // suppression flag stays set while its zero-delay reset is held. Only a
    // keyboard click (detail 0) may be suppressed; a pointer click is not.
    await fireTrustedEvent(settingsLink, { type: 'press', key: 'Shift+Enter' });
    await waitFor(dom, () => messages.length === 2);
    assert.equal(messages.at(-1)!.disposition, 'new-window');
    const clicks = messagesAtClick(settingsLink, messages);
    await fireTrustedEvent(settingsLink, { type: 'click', modifiers: ['ControlOrMeta'] });
    await waitFor(dom, () => clicks.length > 0);
    assert.ok(clicks[0]! > 2, 'the pointer click activates within its own dispatch');
    assert.equal(messages[2]?.type, 'TRUSTED_ACTION_ISSUE', 'a real pointer action must survive keyboard suppression');
    await waitFor(dom, () => messages.length === 4);
    assert.equal(messages.at(-1)!.disposition, 'background-tab');
    await new Promise(resolve => dom.window.setTimeout(resolve, 20));
    assert.equal(messages.length, 4, 'the keyboard default click must not mint a third activation');
});

test('remembered filter order keeps dependent controls with their chips', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        prepare: page => rememberFilterState(page, {
            peakOrder: ['beta', 'tr', 'link', 'gps', 'fav'],
        }),
    });

    assert.deepEqual(filterLabels(dom), ['Has beta', 'Trip report', 'Link', 'GPS track', 'Climbing buddies']);
    assert.ok(chip(dom, 'Trip report').closest('.pbaf-filter-item')!
        .contains(dom.window.document.querySelector('.pbaf-words')));
    assert.ok(chip(dom, 'Has beta').closest('.pbaf-filter-item')!
        .contains(dom.window.document.querySelector('.pbaf-settings-link')));
});

test('Alt+Arrow reorders a focused filter without toggling it', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const hasBeta = chip(dom, 'Has beta');
    const move = new dom.window.KeyboardEvent('keydown', {
        key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true,
    });
    hasBeta.dispatchEvent(move);

    assert.equal(move.defaultPrevented, true);
    assert.deepEqual(filterLabels(dom), ['Climbing buddies', 'GPS track', 'Trip report', 'Has beta', 'Link']);
    assert.deepEqual(filterKeys(dom), ['fav', 'gps', 'tr', 'beta', 'link', 'month']);
    assert.equal(hasBeta.getAttribute('aria-pressed'), 'false');
    const saved = JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!);
    assert.deepEqual(saved.peakOrder, ['fav', 'gps', 'tr', 'beta', 'link', 'month']);
    assert.equal(saved.beta, false);
    assert.equal(dom.window.document.querySelector('.pbaf-order-status').textContent,
        'Has beta moved to position 4 of 6.');
});

test('month grip moves a personal filter without taking over the native dropdown or changing the month', async () => {
    const dom = await loadPageWithBar('climber-ascents.html', {
        fixtures: PAGE_FIXTURES, url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=40786',
        settings: { betaPersonalFilterOrder: ['gps', 'month', 'tr', 'link', 'beta'] },
    });
    chooseMonth(dom, 'Dec–Feb');
    const select = monthSelect(dom);
    const grip = bar(dom).querySelector('.pbaf-month-grip');
    assert.deepEqual(filterKeys(dom), ['gps', 'month', 'tr', 'link', 'beta']);
    const alt = (key: string) => new dom.window.KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true });
    assert.equal(select.dispatchEvent(alt('ArrowDown')), true);
    assert.equal(select.dispatchEvent(alt('ArrowLeft')), true);
    grip.focus();
    assert.equal(grip.dispatchEvent(alt('ArrowLeft')), false);
    assert.equal(dom.window.document.activeElement, grip);
    assert.equal(bar(dom).querySelector('.pbaf-order-status').textContent, 'Ascent month moved to position 1 of 5.');
    grip.click();
    await waitFor(dom, () => (dom.chrome._store.bpbSettings!.betaPersonalFilterOrder as string[])?.[0] === 'month');
    assert.equal(grip.getAttribute('aria-expanded'), 'true', 'a sync acknowledgement must leave the menu open');
    const moves = dom.window.document.querySelectorAll<HTMLButtonElement>('.bpb-layout-menu:not([hidden]) button');
    assert.equal(moves[0]!.disabled, true);
    moves[1]!.click();
    assert.equal(dom.window.document.activeElement, grip);
    assert.deepEqual(filterKeys(dom), ['gps', 'month', 'tr', 'link', 'beta']);
    assert.equal(select.value, 'dec-feb');
    await waitFor(dom, () => (dom.chrome._store.bpbSettings!.betaPersonalFilterOrder as string[])?.[1] === 'month');
    // Simulate a newer month chosen in a separate list tab before sync arrives.
    rememberFilterState(dom, { month: '9' });
    select.focus();
    await dom.chrome.storage.sync.set({ bpbSettings: { betaPersonalFilterOrder: ['link', 'beta', 'month', 'tr', 'gps'] } });
    await waitFor(dom, () => filterKeys(dom)[2] === 'month');
    assert.equal(dom.window.document.activeElement, select);
    assert.equal(select.value, 'dec-feb');
    assert.equal(JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!).month, '9');
    grip.click();
    await dom.chrome.storage.sync.set({ bpbSettings: { betaPersonalFilterOrder: ['month', 'link', 'beta', 'tr', 'gps'] } });
    await waitFor(dom, () => filterKeys(dom)[0] === 'month');
    assert.equal(grip.getAttribute('aria-expanded'), 'false');
    assert.equal(dom.window.document.activeElement, grip, 'sync returns focus from the closed move menu');
});

test('dragging the month grip carries the selector and saves the new order without opening its menu', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    chooseMonth(dom, 'September');
    const select = monthSelect(dom);
    const grip = bar(dom).querySelector('.pbaf-month-grip');
    const start = grip.getBoundingClientRect();
    const offset = select.getBoundingClientRect().left - start.left;
    const first = chip(dom, 'Climbing buddies').getBoundingClientRect();
    const x = first.left + 4, y = first.top + first.height / 2;
    await fireTrustedEvent(grip, { type: 'mouse', action: 'down' });
    await fireTrustedEvent(grip, { type: 'mouse', action: 'move', x, y });
    const lifted = grip.getBoundingClientRect();
    assert.ok(Math.abs(lifted.left + lifted.width / 2 - x) <= 1);
    assert.ok(Math.abs(select.getBoundingClientRect().left - lifted.left - offset) <= 1);
    await fireTrustedEvent(grip, { type: 'mouse', action: 'up', x, y });
    assert.equal(grip.getAttribute('aria-expanded'), 'false');
    assert.equal(select.value, '9');
    assert.deepEqual(filterKeys(dom), ['month', 'fav', 'gps', 'tr', 'link', 'beta']);
    assertResetPlacement(dom);
    await waitFor(dom, () => (dom.chrome._store.bpbSettings!.betaPeakFilterOrder as string[])?.[0] === 'month');
    assert.equal(bar(dom).querySelector('.pbaf-order-status').textContent, 'Ascent month moved to position 1 of 6.');
});

test('pointer drag lifts and follows a filter while neighbors ease into place', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const hasBeta = chip(dom, 'Has beta');
    const hasBetaItem = hasBeta.closest('.pbaf-filter-item')!;
    const favorite = chip(dom, 'Climbing buddies');
    const animations: { item: Element; frames: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
    for (const item of bar(dom).querySelectorAll(':scope > .pbaf-filter-item')) {
        if (item === hasBetaItem) continue;
        const animate = item.animate.bind(item);
        item.animate = (frames: Keyframe[], options: KeyframeAnimationOptions) => {
            animations.push({ item, frames, options });
            return animate(frames, options);
        };
    }
    const start = hasBeta.getBoundingClientRect(), target = favorite.getBoundingClientRect();
    const y = start.top + start.height / 2;
    // The leading edge of the first filter: an unambiguous first slot.
    const targetX = target.left + 4;

    await fireTrustedEvent(hasBeta, { type: 'mouse', action: 'down' });
    await fireTrustedEvent(hasBeta, { type: 'mouse', action: 'move', x: targetX, y, steps: 8 });

    assert.equal(hasBetaItem.hasAttribute('data-pbaf-dragging'), true);
    assert.equal(bar(dom).hasAttribute('data-pbaf-reordering'), true);
    // The lifted chip stays under the pointer however far the reorder moved
    // its slot; its lift scale keeps the center in place.
    const lifted = hasBeta.getBoundingClientRect();
    assert.ok(Math.abs(lifted.left + lifted.width / 2 - targetX) <= 1 && Math.abs(lifted.top + lifted.height / 2 - y) <= 1,
        `the dragged chip follows the pointer: center ${lifted.left + lifted.width / 2} vs ${targetX}`);
    assert.equal(hasBetaItem.style.getPropertyValue('--pbaf-drag-y'), '0px');
    await dom.chrome.storage.sync.set({ bpbSettings: { ...dom.chrome._store.bpbSettings, theme: 'dark' } });
    assert.equal(bar(dom).hasAttribute('data-pbaf-reordering'), true, 'an unrelated settings update must not cancel the drag');
    // Neighbors the lifted chip passed ease from their old slots; the
    // displaced Climbing buddies filter moves right, so it starts left.
    const favoriteItem = favorite.closest('.pbaf-filter-item');
    assert.ok(animations.some(({ item, frames }) => item === favoriteItem && /^translate3d\(-\d/.test(String(frames[0]!.transform))),
        'the displaced Climbing buddies filter eases in from its old slot');
    assert.ok(animations.length > 0 && animations.every(({ frames, options }) =>
        /^translate3d\(-?\d+(?:\.\d+)?px, 0px, 0\)$/.test(String(frames[0]!.transform)) && frames[0]!.transform !== 'translate3d(0px, 0px, 0)'
        && frames[1]!.transform === 'translate3d(0, 0, 0)' && options.duration === 280),
    `displaced neighbors ease into their new slots: ${JSON.stringify(animations.map(({ frames, options }) => [frames, options]))}`);

    await fireTrustedEvent(hasBeta, { type: 'mouse', action: 'up', x: targetX, y });
    // Engines differ on captured pointer release. Neither the release nor a
    // trailing click should toggle a chip without a new pointer or key action.
    hasBeta.click();

    assert.equal(hasBetaItem.hasAttribute('data-pbaf-dragging'), false);
    assert.equal(bar(dom).hasAttribute('data-pbaf-reordering'), false);
    assert.equal(hasBetaItem.style.getPropertyValue('--pbaf-drag-x'), '');
    assert.equal(hasBetaItem.style.getPropertyValue('--pbaf-drag-y'), '');
    assert.deepEqual(filterLabels(dom), ['Has beta', 'Climbing buddies', 'GPS track', 'Trip report', 'Link']);
    const saved = JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!);
    assert.deepEqual(saved.peakOrder, ['beta', 'fav', 'gps', 'tr', 'link', 'month']);
    assert.equal(saved.beta, false, 'finishing a drag must not activate the filter');
    assert.equal(dom.window.document.querySelector('.pbaf-order-status').textContent,
        'Has beta moved to position 1 of 6.');
});

test('Escape returns a lifted filter to its starting slot without toggling it', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const startingOrder = filterLabels(dom);
    const hasBeta = chip(dom, 'Has beta');
    const hasBetaItem = hasBeta.closest('.pbaf-filter-item')!;
    const favorite = chip(dom, 'Climbing buddies');
    favorite.closest('.pbaf-filter-item')!.getBoundingClientRect = () => ({
        x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 40, width: 100, height: 40, toJSON: () => ({}),
    });
    dom.window.document.elementFromPoint = () => favorite;

    hasBeta.dispatchEvent(new dom.window.MouseEvent('pointerdown', {
        bubbles: true, cancelable: true, button: 0, clientX: 300, clientY: 20,
    }));
    dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', {
        bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 20,
    }));
    assert.notDeepEqual(filterLabels(dom), startingOrder);

    const escape = new dom.window.KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true,
    });
    dom.window.dispatchEvent(escape);
    hasBeta.click();

    assert.equal(escape.defaultPrevented, true);
    assert.deepEqual(filterLabels(dom), startingOrder);
    assert.equal(hasBetaItem.hasAttribute('data-pbaf-dragging'), false);
    assert.equal(hasBeta.getAttribute('aria-pressed'), 'false');
    assert.equal(dom.window.document.querySelector('.pbaf-order-status').textContent,
        'Filter reordering canceled.');
});

test('Fav climbers counts climber rows and AND-composes with Has beta', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        settings: { favoritesSource: 'custom' },
        local: { [FAVORITES_KEY]: favoriteStore(customCids) },
        prepare: page => rememberFilterState(page, { beta: true }),
    });
    const ids = new Set<number | null>(customCids);
    const favoriteRows = dataRows(dom).filter(row => ids.has(rowCid(row)));
    const defaultVisibleFavorites = visibleRows(dom).filter(row => ids.has(rowCid(row)));
    assert.ok(favoriteRows.length > 0);
    assert.equal(chipCount(dom, 'Fav climbers'), String(favoriteRows.length));

    chip(dom, 'Fav climbers').click();
    assert.equal(visibleRows(dom).length, defaultVisibleFavorites.length);
    assert.ok(visibleRows(dom).every(row => ids.has(rowCid(row))));
});

test('Fav climbers can filter independently and persists with the other chips', async () => {
    const dom = await loadPage(SMALL, {
        url: SMALL_URL,
        settings: { favoritesSource: 'custom' },
        local: { [FAVORITES_KEY]: favoriteStore(customCids) },
        prepare: page => page.window.localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({
            beta: false, tr: false, minWords: 1, gps: false, link: false, fav: true,
        })),
    });
    await waitFor(dom, () => bar(dom));
    const ids = new Set<number | null>(customCids);
    assert.equal(visibleRows(dom).length, dataRows(dom).filter(row => ids.has(rowCid(row))).length);
    assert.equal(chip(dom, 'Fav climbers').getAttribute('aria-pressed'), 'true');

    dom.window.document.querySelector('.pbaf-reset').click();
    assert.equal(visibleRows(dom).length, dataRows(dom).length);
    assert.equal(JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!).fav, false);
});

test('an empty custom list keeps the saved filter active with explicit recovery', async () => {
    const dom = await loadPage(SMALL, {
        url: SMALL_URL,
        settings: { favoritesSource: 'custom' },
        local: { [FAVORITES_KEY]: favoriteStore([]) },
        prepare: page => page.window.localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({
            beta: false, tr: false, minWords: 1, gps: false, link: false, fav: true,
        })),
    });
    await waitFor(dom, () => bar(dom));
    assert.equal(chip(dom, 'Fav climbers').disabled, false);
    assert.equal(chip(dom, 'Fav climbers').getAttribute('aria-pressed'), 'true');
    assert.equal(visibleRows(dom).length, 0);
    dom.window.document.querySelector('.pbaf-reset').click();
    assert.equal(visibleRows(dom).length, dataRows(dom).length);
});

test('local favorite changes update the custom filter live', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        settings: { favoritesSource: 'custom' },
        local: { [FAVORITES_KEY]: favoriteStore([]) },
    });
    assert.equal(chip(dom, 'Fav climbers').disabled, false);

    await dom.chrome.storage.local.set({ [FAVORITES_KEY]: favoriteStore(customCids) });
    await waitFor(dom, () => Number(chipCount(dom, 'Fav climbers')) > 0);
    assert.equal(chipCount(dom, 'Fav climbers'), String(
        dataRows(dom).filter(row => customCids.includes(rowCid(row)!)).length));
});

test('buddy mode reads the owner-scoped local cache', async () => {
    const cache = {
        ownerCid: 900001,
        entries: customCids.map((cid, index) => ({ cid, name: `Buddy ${index + 1}` })),
        fetchedAt: Date.now(),
    };
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL, local: { [BUDDY_CACHE_KEY]: cache },
        prepare: page => {
            const owner = page.window.document.createElement('a');
            owner.href = '/climber/ClimbListC.aspx?cid=900001'; owner.textContent = 'My Ascents';
            const account = page.window.document.createElement('div'); account.textContent = 'Logged in: Test | ';
            account.append(owner); page.window.document.body.prepend(account);
        } });
    const expected = dataRows(dom).filter(row => customCids.includes(rowCid(row)!)).length;
    assert.equal(chipCount(dom, 'Climbing buddies'), String(expected));
    assert.equal(chip(dom, 'Climbing buddies').disabled, false);
});

test('a cache from another signed-in account is treated as absent', async () => {
    const cache = {
        ownerCid: 900099,
        entries: [{ cid: customCids[0], name: 'Other Account Buddy' }],
        fetchedAt: Date.now(),
    };
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        local: { [BUDDY_CACHE_KEY]: cache },
        prepare: page => {
            const owner = page.window.document.createElement('a');
            owner.href = '/climber/ClimbListC.aspx?cid=900001';
            owner.textContent = 'My Ascents';
            const account = page.window.document.createElement('div'); account.textContent = 'Logged in: Test | ';
            account.append(owner); page.window.document.body.prepend(account);
        },
    });
    const buddyChip = chip(dom, 'Climbing buddies');
    assert.equal(buddyChip.querySelector('.pbaf-count').hidden, true);
    assert.equal(chipCount(dom, 'Climbing buddies'), '', 'an unknown Buddy count must not look like a known zero');
    assert.equal(buddyChip.disabled, false, 'the signed-in owner can load a fresh list');
    assert.match(buddyChip.title, /Load your Peakbagger Buddy List/);
});

test('an active stale buddy cache filters immediately and revalidates once', async () => {
    const stale = {
        ownerCid: 900001,
        entries: [{ cid: customCids[0], name: 'Saved Buddy' }],
        fetchedAt: 1,
    };
    let fetches = 0;
    let fetchedUrl = '';
    const dom = await loadPage(SMALL, {
        url: SMALL_URL,
        local: { [BUDDY_CACHE_KEY]: stale },
        prepare: page => {
            const owner = page.window.document.createElement('a');
            owner.href = '/climber/ClimbListC.aspx?cid=900001';
            owner.textContent = 'My Ascents';
            const account = page.window.document.createElement('div'); account.textContent = 'Logged in: Test | ';
            account.append(owner); page.window.document.body.prepend(account);
            page.window.localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({
                beta: false, tr: false, minWords: 1, gps: false, link: false, fav: true,
            }));
            page.window.fetch = async url => {
                fetches++;
                fetchedUrl = String(url);
                return new page.window.Response(buddyFixture, { status: 200 });
            };
        },
    });
    await waitFor(dom, () => dom.chrome._localStore[BUDDY_CACHE_KEY]?.fetchedAt > 1);
    assert.equal(fetches, 1);
    assert.match(fetchedUrl, /report\/report\.aspx\?r=b&cid=900001$/);
    assert.equal(dom.chrome._localStore[BUDDY_CACHE_KEY].ownerCid, 900001);
    assert.equal(dom.chrome._localStore[BUDDY_CACHE_KEY].entries.length, 6);
});

test('a refreshed Buddy List from another account is rejected while the stale cache remains usable', async () => {
    const stale = {
        ownerCid: 900001,
        entries: [{ cid: customCids[0], name: 'Saved Buddy' }],
        fetchedAt: 1,
    };
    const otherAccount = buddyFixture.replace(
        'climber/climber.aspx?cid=900001">My Home Page',
        'climber/climber.aspx?cid=900099">My Home Page'
    );
    const dom = await loadPage(SMALL, {
        url: SMALL_URL,
        local: { [BUDDY_CACHE_KEY]: stale },
        prepare: page => {
            const owner = page.window.document.createElement('a');
            owner.href = '/climber/ClimbListC.aspx?cid=900001';
            owner.textContent = 'My Ascents';
            const account = page.window.document.createElement('div'); account.textContent = 'Logged in: Test | ';
            account.append(owner); page.window.document.body.prepend(account);
            page.window.localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({
                beta: false, tr: false, minWords: 1, gps: false, link: false, fav: true,
            }));
            page.window.fetch = async () => new page.window.Response(otherAccount, { status: 200 });
        },
    });
    await waitFor(dom, () => /different Peakbagger account/i.test(chip(dom, 'Climbing buddies')?.title || ''));
    assert.equal(dom.chrome._localStore[BUDDY_CACHE_KEY].fetchedAt, 1);
    assert.match(chip(dom, 'Climbing buddies').title, /Using your saved Buddy List/);
    assert.equal(chip(dom, 'Climbing buddies').disabled, false);
});

test('a refreshed Buddy List stays usable when only the local cache write fails', async () => {
    const stale = {
        ownerCid: 900001,
        entries: [{ cid: customCids[0], name: 'Saved Buddy' }],
        fetchedAt: 1,
    };
    const dom = await loadPage(SMALL, {
        url: SMALL_URL,
        local: { [BUDDY_CACHE_KEY]: stale },
        prepare: page => {
            const owner = page.window.document.createElement('a');
            owner.href = '/climber/ClimbListC.aspx?cid=900001';
            owner.textContent = 'My Ascents';
            const account = page.window.document.createElement('div'); account.textContent = 'Logged in: Test | ';
            account.append(owner); page.window.document.body.prepend(account);
            page.window.localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({
                beta: false, tr: false, minWords: 1, gps: false, link: false, fav: true,
            }));
            page.window.fetch = async () => new page.window.Response(buddyFixture, { status: 200 });
            page.chrome.storage.local.set = async () => { throw new Error('storage unavailable'); };
        },
    });
    await waitFor(dom, () => /loaded, but Better Peakbagger could not save it/i.test(
        chip(dom, 'Climbing buddies')?.title || ''
    ));
    assert.equal(chip(dom, 'Climbing buddies').disabled, false,
        'the freshly fetched non-empty list remains active in memory even when none match this peak');
    assert.equal(dom.chrome._localStore[BUDDY_CACHE_KEY].fetchedAt, 1,
        'the failed write does not pretend the persisted cache was refreshed');
});

test('visiting the implicit signed-in Buddy List refreshes the cache without another request', async () => {
    let fetches = 0;
    const dom = await loadPage('report-buddy-list.html', {
        fixtures: PAGE_FIXTURES,
        url: 'https://peakbagger.com/report/report.aspx?r=b',
        prepare: page => { page.window.fetch = async () => { fetches++; throw new Error('unexpected fetch'); }; },
    });
    await waitFor(dom, () => dom.chrome._localStore[BUDDY_CACHE_KEY]?.entries?.length === 6);
    assert.equal(fetches, 0);
    assert.equal(dom.chrome._localStore[BUDDY_CACHE_KEY].ownerCid, 900001);
});

test('Buddy helper snapshots authenticate the extension and favorites URL or legacy extension origin', async () => {
    const listeners: MessageListener[] = [];
    const dom = await loadPage('report-buddy-list.html', {
        fixtures: PAGE_FIXTURES,
        url: 'https://peakbagger.com/report/report.aspx?r=b',
        prepare: page => captureMessageListeners(page, listeners),
    });
    await waitFor(dom, () => dom.chrome._localStore[BUDDY_CACHE_KEY]?.entries?.length === 6);
    const read = (sender: Record<string, unknown>) => {
        let result: BuddyRead | undefined;
        listeners.forEach(listener => listener({ type: 'BUDDY_PAGE_READ' }, sender, value => { result = value; }));
        return result;
    };
    const sender = { id: dom.chrome.runtime.id, url: dom.chrome.runtime.getURL('options/favorites.html') };
    const result = read(sender)!;
    assert.equal(result.url, 'https://peakbagger.com/report/report.aspx?r=b');
    assert.equal(result.cache?.ownerCid, 900001);
    assert.equal(result.cache?.entries.length, 6);
    const published = structuredClone(dom.chrome._localStore[BUDDY_CACHE_KEY]);
    dom.window.Date.now = () => published.fetchedAt + 1000;
    assert.deepEqual(JSON.parse(JSON.stringify(read(sender)!.cache)), published,
        'reading the helper later acknowledges the exact published report without refreshing its age');
    const legacy = { id: sender.id, origin: dom.chrome.runtime.getURL('').replace(/\/$/, '') };
    assert.equal(read(legacy)?.cache?.entries?.length, 6,
        'Chrome 128 supplies the extension origin but omits the sender URL');
    for (const untrusted of [
        { ...legacy, id: 'another-extension' },
        { ...legacy, origin: 'https://peakbagger.com' },
        { id: sender.id },
        { ...legacy, url: dom.chrome.runtime.getURL('options/options.html') },
        { ...legacy, url: null },
        { ...legacy, url: '' },
    ]) assert.equal(read(untrusted), undefined);
    assert.equal(read({ ...sender, id: 'another-extension' }), undefined);
    assert.equal(read({ ...sender, url: 'https://peakbagger.com/report/report.aspx?r=b' }), undefined);
    dom.window.close();
});

test('Buddy helper snapshots reject missing identity, challenge pages, and another owner report', async () => {
    for (const scenario of ['signed-out', 'challenge', 'other-owner', 'invalid-cid']) {
        const listeners: MessageListener[] = [];
        const cid = scenario === 'other-owner' ? '&cid=900002' : scenario === 'invalid-cid' ? '&cid=invalid' : '';
        const dom = await loadPage('report-buddy-list.html', {
            fixtures: PAGE_FIXTURES,
            url: `https://peakbagger.com/report/report.aspx?r=b${cid}`,
            prepare: page => {
                captureMessageListeners(page, listeners);
                if (scenario === 'signed-out') page.window.document.querySelector('a[href*="climber/climber.aspx?cid=900001"]').remove();
                if (scenario === 'challenge') page.window.document.body.innerHTML = '<h1>Just a moment...</h1>';
            },
        });
        await waitFor(dom, () => dom.window.document.readyState !== 'loading');
        let result: BuddyRead | undefined;
        listeners.forEach(listener => listener({ type: 'BUDDY_PAGE_READ' }, {
            id: dom.chrome.runtime.id, url: dom.chrome.runtime.getURL('options/favorites.html'),
        }, value => { result = value; }));
        assert.equal(result?.cache, null, scenario);
        assert.equal(dom.chrome._localStore[BUDDY_CACHE_KEY], undefined, scenario);
        dom.window.close();
    }
});

test('visiting an empty signed-in Buddy List replaces an older cached list', async () => {
    const oldCache = {
        ownerCid: 900001,
        entries: [{ cid: 900002, name: 'Old Buddy' }],
        fetchedAt: 1,
    };
    const dom = await loadPage('report-buddy-list.html', {
        fixtures: PAGE_FIXTURES,
        url: 'https://peakbagger.com/report/report.aspx?r=b',
        local: { [BUDDY_CACHE_KEY]: oldCache },
        prepare: page => {
            const rows = Array.from(page.window.document.querySelectorAll('#RGridView tr'));
            rows.slice(1).forEach(row => row.remove());
        },
    });
    await waitFor(dom, () => dom.chrome._localStore[BUDDY_CACHE_KEY]?.fetchedAt > 1);
    assert.equal(dom.chrome._localStore[BUDDY_CACHE_KEY].entries.length, 0);
});

test('trip-report chip applies its inline word threshold', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const originalCount = Number(chipCount(dom, 'Trip report'));

    // The threshold is per-page UI state, edited through the inline input.
    const wordsInput = dom.window.document.querySelector('.pbaf-words input');
    assert.equal(wordsInput.getAttribute('aria-label'), 'Trip report filter minimum word count');
    wordsInput.value = '100';
    wordsInput.dispatchEvent(new dom.window.Event('input'));

    chip(dom, 'Trip report').click();
    assert.match(dom.window.document.querySelector('.pbaf-words').textContent, /Trip report filter:\s*≥\s*words/);
    // Independent expectation: rows whose TR cell reports >= 100 words.
    // (Every such row also counts as beta, so stacking with "Has beta" is a no-op.)
    const expected = dataRows(dom).filter(r => {
        const m = /^TR-(\d+)/.exec(r.cells[4].textContent.trim());
        return m && parseInt(m[1], 10) >= 100;
    }).length;
    assert.ok(expected > 0 && expected < originalCount);
    assert.equal(visibleRows(dom).length, expected);
});

test('the synced Has-beta definition and page-local trip-report threshold visibly AND-compose', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        settings: { betaTr: false, betaGps: true, betaLink: false },
        prepare: page => rememberFilterState(page, { beta: true, tr: true, minWords: 100 })
    });
    const expected = dataRows(dom).filter(row => {
        const match = /^TR-(\d+)/.exec(row.cells[4].textContent.trim());
        return rowHasGps(row) && match && Number(match[1]) >= 100;
    }).length;

    assert.ok(expected > 0);
    assert.equal(visibleRows(dom).length, expected);
    assert.equal(chip(dom, 'Has beta').getAttribute('aria-pressed'), 'true');
    assert.equal(chip(dom, 'Trip report').getAttribute('aria-pressed'), 'true');
    assert.equal(dom.window.document.querySelector('.pbaf-beta-definition').textContent,
        'Change what “Has beta” means →');
    assert.equal(dom.window.document.querySelector('.pbaf-words input').value, '100');
});

test('reset clears remembered filters across visits without changing sort or filter order', async () => {
    const key = 'pbAscentBetaFilter.v1';
    const peakOrder = ['month', 'tr', 'beta', 'gps', 'link', 'fav'];
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL, width: 1280,
        prepare: page => rememberFilterState(page, { tr: true, minWords: 1_000_000, month: '3', gps: true, peakOrder })
    });

    assert.equal(visibleRows(dom).length, 0);
    assert.equal(status(dom), `Showing 0 of ${dataRows(dom).length} ascents`);
    assert.ok(sectionRows(dom).every(row => row.style.display === 'none'));
    sortControl(dom).click();
    const sorted = dateTexts(dom);
    const reset = resetButton(dom);
    assert.equal(reset.getAttribute('aria-disabled'), 'false');
    const before = reset.getBoundingClientRect();
    reset.focus();
    reset.click();
    const after = reset.getBoundingClientRect();
    assert.ok(Math.abs(after.x - before.x) <= 1 && Math.abs(after.y - before.y) <= 1,
        'Reset stays in place when the word count and empty-list recovery close');
    assert.equal(dom.window.document.activeElement, reset);
    assert.equal(reset.getAttribute('aria-disabled'), 'true');
    assert.equal(monthSelect(dom).value, '');
    assert.equal(bar(dom).querySelector('.pbaf-words input').value, '1');
    assert.deepEqual(dateTexts(dom), sorted);
    assert.deepEqual(filterKeys(dom), peakOrder);
    assert.equal(visibleRows(dom).length, dataRows(dom).length);
    assert.ok(sectionRows(dom).every(row => row.style.display === ''));
    const saved = dom.window.localStorage.getItem(key)!;
    assert.equal(JSON.parse(saved).minWords, 1);
    const next = await loadPageWithBar(SMALL, {
        url: SMALL_URL, prepare: page => page.window.localStorage.setItem(key, saved),
    });
    assert.deepEqual(filterKeys(next), peakOrder);
    assert.equal(visibleRows(next).length, dataRows(next).length);
    assert.equal(resetButton(next).getAttribute('aria-disabled'), 'true');
});

test('"has beta" definition comes from settings (GPS-only)', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        settings: { betaTr: false, betaLink: false },
        prepare: page => rememberFilterState(page, { beta: true })
    });
    const expected = dataRows(dom).filter(rowHasGps).length;
    assert.ok(expected > 0);
    assert.equal(chipCount(dom, 'Has beta'), String(expected));
    assert.equal(visibleRows(dom).length, expected);
    assert.match(chip(dom, 'Has beta').title, /GPS track/);
    assert.doesNotMatch(chip(dom, 'Has beta').title, /trip report/);
    assert.equal(dom.window.document.querySelector('.pbaf-beta-definition').textContent,
        'Change what “Has beta” means →');
});

test('beta trip-report signal honors its own word threshold', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        settings: { betaGps: false, betaLink: false, betaTrMinWords: 100 },
        prepare: page => rememberFilterState(page, { beta: true })
    });
    const expected = dataRows(dom).filter(r => {
        const m = /^TR-(\d+)/.exec(r.cells[4].textContent.trim());
        return m && parseInt(m[1], 10) >= 100;
    }).length;
    assert.ok(expected > 0);
    assert.equal(chipCount(dom, 'Has beta'), String(expected));
    assert.equal(visibleRows(dom).length, expected);
    assert.match(chip(dom, 'Has beta').title, /≥ 100 words/);
    assert.equal(dom.window.document.querySelector('.pbaf-beta-definition').textContent,
        'Change what “Has beta” means →');
});

test('an all-off beta definition falls back to all-on', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        settings: { betaTr: false, betaGps: false, betaLink: false }
    });
    const expected = defaultBetaRows(dom).length;
    assert.ok(expected > 0);
    assert.equal(chipCount(dom, 'Has beta'), String(expected));
});

test('beta definition changes apply live via storage.onChanged', async () => {
    const dom = await loadPageWithBar(SMALL, {
        url: SMALL_URL,
        prepare: page => rememberFilterState(page, { beta: true })
    });
    const initial = Number(chipCount(dom, 'Has beta'));
    const expected = dataRows(dom).filter(rowHasGps).length;
    assert.ok(initial > expected && expected > 0);

    await dom.chrome.storage.sync.set({ bpbSettings: { betaTr: false, betaLink: false } });
    await new Promise(resolve => dom.window.setTimeout(resolve, 10));

    assert.equal(chipCount(dom, 'Has beta'), String(expected));
    assert.equal(visibleRows(dom).length, expected);
    assert.equal(dom.window.document.querySelector('.pbaf-beta-definition').textContent,
        'Change what “Has beta” means →');
});

test('the date header is one persistent toggle with no backend links', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });

    assert.equal(arrow(dom).textContent.trim(), '▲');
    assert.equal(sortControl(dom).textContent.trim(), 'Ascent Date ▲');
    assert.equal(sortControl(dom).tagName, 'BUTTON');
    assert.equal(sortControl(dom).type, 'button');
    assert.equal(sortControl(dom).closest('th')!.getAttribute('aria-sort'), 'ascending');
    assert.equal(sortControl(dom).closest('th')!.querySelectorAll('a[href]').length, 0);
    const before = dateTexts(dom);
    const labelsBefore = sectionLabels(dom);
    const visibleBefore = visibleRows(dom).length;

    sortControl(dom).click();

    assert.equal(arrow(dom).textContent.trim(), '▼');
    assert.equal(sortControl(dom).closest('th')!.getAttribute('aria-sort'), 'descending');
    assert.match(dom.window.location.search, /sort=ascentdated(&|$)/i);
    assert.deepEqual(dateTexts(dom), before.slice().reverse());
    assert.deepEqual(sectionLabels(dom), labelsBefore.slice().reverse());
    // The active filter survives the reorder untouched.
    assert.equal(visibleRows(dom).length, visibleBefore);

    // Clicking the same control restores the served order exactly.
    sortControl(dom).click();
    assert.deepEqual(dateTexts(dom), before);
    assert.equal(arrow(dom).textContent.trim(), '▲');
    assert.ok(dom.window.location.search.match(/sort=ascentdate(&|$)/i));
});

test('capture guard intercepts native header sort links but lets year links navigate', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const { document, MouseEvent } = dom.window;

    // Recreate the native header link that exists before initialization replaces
    // the pair. The document-start guard must prevent its navigation and route
    // the requested direction through the now-ready DOM sorter.
    const nativeHeader = document.createElement('th');
    nativeHeader.innerHTML = '<a href="?pid=1039&sort=ascentdated&u=ft&y=9998">Ascent Date</a>';
    document.body.appendChild(nativeHeader);
    const header = nativeHeader.querySelector('a')!;
    const headerEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    header.dispatchEvent(headerEvent);
    assert.equal(headerEvent.defaultPrevented, true);
    assert.equal(arrow(dom).textContent.trim(), '▼');

    // A year-jump-style link is outside a th, so the guard must leave it alone.
    const jump = document.createElement('a');
    jump.href = 'PeakAscents.aspx?pid=1039&sort=ascentdate&u=ft&y=1999';
    jump.textContent = '1999';
    document.body.appendChild(jump);
    let preventedByGuard = null;
    jump.addEventListener('click', event => {
        preventedByGuard = event.defaultPrevented;
        event.preventDefault(); // Keep the fixture frame from really navigating.
    });
    const jumpEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    jump.dispatchEvent(jumpEvent);
    assert.equal(preventedByGuard, false);
});

test('a modified click on a native header sort link is left to the browser', async () => {
    // Until the sorter replaces them these headers are still anchors carrying
    // Peakbagger's own sort= URL, and the guard runs at document_start during
    // exactly that window. Ctrl/cmd/shift-click means "open that sorted list in
    // a new tab"; the guard used to swallow it and sort this page instead.
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL });
    const { document, MouseEvent } = dom.window;

    const nativeHeader = document.createElement('th');
    nativeHeader.innerHTML = '<a href="?pid=1039&sort=ascentdated&u=ft&y=9998">Ascent Date</a>';
    document.body.appendChild(nativeHeader);
    const header = nativeHeader.querySelector('a')!;

    const servedOrder = dateTexts(dom);
    const servedArrow = arrow(dom).textContent.trim();
    for (const modifier of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
        let preventedByGuard: boolean | null = null;
        const observe = (event: Event) => {
            preventedByGuard = event.defaultPrevented;
            event.preventDefault(); // Keep the fixture frame from really navigating.
        };
        header.addEventListener('click', observe);
        header.dispatchEvent(new MouseEvent('click', {
            bubbles: true, cancelable: true, [modifier]: true
        }));
        header.removeEventListener('click', observe);
        assert.equal(preventedByGuard, false, `${modifier}-click must reach the browser`);
        assert.deepEqual(dateTexts(dom), servedOrder, `${modifier}-click must not reorder this page`);
        assert.equal(arrow(dom).textContent.trim(), servedArrow);
    }

    // A middle click never opens a sort in place either.
    let middlePrevented = null;
    header.addEventListener('click', event => {
        middlePrevented = event.defaultPrevented;
        event.preventDefault();
    });
    header.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 }));
    assert.equal(middlePrevented, false, 'a middle click must reach the browser');
    assert.deepEqual(dateTexts(dom), servedOrder);

    // The plain click still belongs to the sorter.
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
    header.dispatchEvent(plain);
    assert.equal(plain.defaultPrevented, true);
    assert.equal(arrow(dom).textContent.trim(), '▼');
});

test('sort clicks fall back to native navigation when initialization fails', async () => {
    // Force a deterministic fault inside setupInstantTableSort. The fixture
    // window has its own intrinsics, so this cannot leak into other tests.
    const dom = await loadPage(SMALL, {
        url: SMALL_URL,
        prepare: page => page.window.eval(
            'Intl.Collator = function () { throw new Error("forced Collator failure"); };')
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(bar(dom), null, 'the filter bar must not appear after the forced failure');
    assert.notEqual(table(dom).style.getPropertyValue('visibility'), 'hidden',
        'a failed initialization must reveal the untouched host table');

    const header = dom.window.document.querySelector('th a[href*="sort="]');
    assert.ok(header, 'the native sort links must remain in place');
    let preventedByGuard = null;
    header.addEventListener('click', event => {
        preventedByGuard = event.defaultPrevented;
        event.preventDefault(); // Keep the fixture frame from really navigating.
    });
    header.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.equal(preventedByGuard, false,
        'a failed initialization must release sort clicks to native navigation');
});

test('a desc-served page starts with the ▼ indicator and reverses to asc', async () => {
    const dom = await loadPageWithBar('21500-y9998-sort-ascentdated.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=21500&u=ft&y=9998&sort=ascentdated'
    });
    assert.equal(arrow(dom).textContent.trim(), '▼');
    const before = dateTexts(dom);
    sortControl(dom).click();
    assert.deepEqual(dateTexts(dom), before.slice().reverse());
    assert.equal(arrow(dom).textContent.trim(), '▲');
});

test('a non-date-served page replaces backend links and preserves its active sort', async () => {
    const dom = await loadPageWithBar('8241-y9999-sort-quality.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=8241&u=ft&y=9999&sort=Quality'
    });

    assert.ok(sortControl(dom));
    assert.equal(tableSortControl(dom, 'Qlty').closest('th')!.getAttribute('aria-sort'), 'descending');
    assert.equal(tableSortControl(dom, 'Qlty').querySelector('.pbaf-sort-arrow').textContent.trim(), '▼');
    assert.equal(table(dom).querySelectorAll('th a[href]').length, 0);
    assert.equal(sectionRows(dom).length, 0);
});

test('all native sortable headers become client-side controls', async () => {
    const dom = await loadPageWithBar('1039-default-full-columns.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039'
    });
    const header = [...table(dom).rows].find(row => row.cells[0]?.tagName === 'TH')!;
    const labels = [...header.querySelectorAll('.pbaf-table-sort')]
        .map(control => control.firstChild!.textContent!.trim());

    assert.deepEqual(labels, [
        'Climber', 'Ascent Date', 'Type', 'GPS', 'TR-Words', 'Route',
        'Gain-Ft', 'Mi', 'Route Icons', 'Gear Icons', 'Qlty', 'Link'
    ]);
    assert.equal(header.querySelectorAll('a[href]').length, 0);
    assert.ok([...header.querySelectorAll<HTMLButtonElement>('.pbaf-table-sort')].every(control => control.type === 'button'));
});

test('text and numeric controls sort existing rows in both directions', async () => {
    const dom = await loadPageWithBar('1039-default-full-columns.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039'
    });
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const climbers = () => dataRows(dom).map(row => row.cells[0].textContent.trim());
    const words = () => dataRows(dom).map(row => {
        const match = /TR-(\d+)/.exec(row.cells[4].textContent.trim());
        return match ? parseInt(match[1], 10) : 0;
    });
    const isOrdered = <T, >(values: T[], compare: (left: T, right: T) => number) => values.every((value, index) =>
        index === 0 || compare(values[index - 1]!, value) <= 0
    );

    tableSortControl(dom, 'Climber').click();
    assert.ok(isOrdered(climbers(), (left, right) => collator.compare(left, right)));
    assert.ok(sectionRows(dom).every(row => row.hidden));

    tableSortControl(dom, 'Climber').click();
    assert.ok(isOrdered(climbers(), (left, right) => collator.compare(right, left)));

    tableSortControl(dom, 'TR-Words').click();
    assert.ok(isOrdered(words(), (left, right) => right - left));
    tableSortControl(dom, 'TR-Words').click();
    assert.ok(isOrdered(words(), (left, right) => left - right));
});

test('switching back to date restores exact rows and year separators', async () => {
    const dom = await loadPageWithBar('1039-default-full-columns.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=1039'
    });
    const datesBefore = dateTexts(dom);
    const sectionsBefore = sectionLabels(dom);

    tableSortControl(dom, 'GPS').click();
    assert.ok(sectionRows(dom).every(row => row.hidden));

    sortControl(dom).click();
    assert.deepEqual(dateTexts(dom), datesBefore);
    assert.deepEqual(sectionLabels(dom), sectionsBefore);
    assert.ok(sectionRows(dom).every(row => !row.hidden));
});

test('default views sort their current rows without adopting backend-link params', async () => {
    // The native links add y=9998, but the current table is already a complete
    // sortable row set. Reordering it must preserve the default-view URL.
    const dom = await loadPageWithBar('2296-rainier-default-recent-year.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=2296'
    });
    const before = dateTexts(dom);
    sortControl(dom).click();
    assert.deepEqual(dateTexts(dom), before.slice().reverse());
    assert.equal(new dom.window.URL(dom.window.location.href).searchParams.get('y'), null);
    assert.equal(new dom.window.URL(dom.window.location.href).searchParams.get('sort'), 'ascentdated');
});

test('personal ClimbListC pages retain the beta bar and persistent date toggle', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=40786',
        prepare: page => rememberFilterState(page, {
            personalOrder: ['beta', 'link', 'gps', 'tr'],
        }),
    });
    await waitFor(dom, () => bar(dom) && sortControl(dom));

    assert.ok(bar(dom));
    assert.deepEqual(filterLabels(dom), ['Has beta', 'Link', 'GPS track', 'Trip report']);
    assert.equal(status(dom), '38 ascents');
    assert.equal(sortControl(dom).textContent.trim(), 'Ascent Date ▲');
    assert.equal(sortControl(dom).tabIndex, 0);
    const visibleBefore = visibleRows(dom).length;
    const before = dateTexts(dom);
    sortControl(dom).dispatchEvent(new dom.window.KeyboardEvent('keydown', {
        key: ' ', bubbles: true, cancelable: true
    }));
    assert.deepEqual(dateTexts(dom), before.slice().reverse());
    assert.equal(visibleRows(dom).length, visibleBefore);
    const url = new dom.window.URL(dom.window.location.href);
    assert.equal(url.searchParams.get('cid'), '40786');
    assert.equal(url.searchParams.get('y'), null);
    assert.equal(url.searchParams.get('sort'), 'ascentdated');
});

test('personal ascent lists ignore remembered climber filters across visits and chip changes', async t => {
    const storageKey = 'pbAscentBetaFilter.v1';
    const open = async (fixture: string, options: LoadPageOptions) => {
        const dom = await loadPageWithBar(fixture, options);
        t.after(() => dom.window.close());
        return dom;
    };
    // Carry the actual saved state between same-origin pages, rather than
    // resetting every page to an independent first visit.
    const carryState = (previous: Dom) => (page: Dom) => page.window.localStorage.setItem(
        storageKey, previous.window.localStorage.getItem(storageKey)!);
    const saved = (dom: Dom) => JSON.parse(dom.window.localStorage.getItem(storageKey)!);
    const peakOptions = {
        url: SMALL_URL,
        settings: { favoritesSource: 'custom' },
        local: { [FAVORITES_KEY]: favoriteStore(customCids) },
    };
    const peak = await open(SMALL, peakOptions);
    chip(peak, 'Fav climbers').click();
    const favoriteRows = dataRows(peak).filter(row => customCids.includes(rowCid(row)!)).length;
    assert.ok(favoriteRows > 0 && favoriteRows < dataRows(peak).length);
    assert.equal(visibleRows(peak).length, favoriteRows);
    assert.equal(saved(peak).fav, true);

    const personalOptions = {
        fixtures: PAGE_FIXTURES,
        url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=40786&sort=ascentdated',
    };
    const personal = await open('climber-ascents.html', {
        ...personalOptions, prepare: carryState(peak),
    });
    const total = dataRows(personal).length;
    assert.ok(total > 0);
    assert.equal(bar(personal).querySelector('[data-filter-key="fav"]'), null);
    assert.ok([...bar(personal).querySelectorAll('.pbaf-chip')]
        .every(control => control.getAttribute('aria-pressed') === 'false'));
    assert.equal(visibleRows(personal).length, total,
        'a climber filter with no control on My Ascents must not hide any rows');
    assert.equal(status(personal), `${total} ascents`);
    assert.equal(resetButton(personal).getAttribute('aria-disabled'), 'true');
    assertResetPlacement(personal);
    assert.equal(saved(personal).fav, true, 'visiting My Ascents preserves the peak-list preference');

    // This legacy personal-list fixture has no GPS column. An explicit GPS
    // selection legitimately matches nothing; turning it off restores all rows.
    chip(personal, 'GPS track').click();
    assert.equal(visibleRows(personal).length, 0);
    chip(personal, 'GPS track').click();
    assert.equal(visibleRows(personal).length, total);

    const reports = dataRows(personal).filter(rowHasTripReport).length;
    assert.ok(reports > 0 && reports < total);
    chip(personal, 'Trip report').click();
    assert.equal(visibleRows(personal).length, reports);
    assert.equal(status(personal), `Showing ${reports} of ${total} ascents`);

    const reloaded = await open('climber-ascents.html', {
        ...personalOptions, prepare: carryState(personal),
    });
    assert.equal(visibleRows(reloaded).length, reports, 'reload preserves the visible trip-report filter');
    resetButton(reloaded).click();
    assert.equal(visibleRows(reloaded).length, total);
    assert.equal(status(reloaded), `${total} ascents`);
    assert.equal(resetButton(reloaded).getAttribute('aria-disabled'), 'true');
    assert.equal(saved(reloaded).fav, true, 'personal chip changes preserve the peak-list preference');

    const returned = await open(SMALL, { ...peakOptions, prepare: carryState(reloaded) });
    assert.equal(chip(returned, 'Fav climbers').getAttribute('aria-pressed'), 'true');
    assert.equal(visibleRows(returned).length, favoriteRows,
        'returning to the peak list reapplies its remembered climber filter');
});

test('personal all-years date URLs toggle in place', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=40786&sort=AscentDate&u=ft&j=-1&y=9999'
    });
    await waitFor(dom, () => bar(dom) && sortControl(dom));

    assert.ok(bar(dom));
    const before = dateTexts(dom);
    sortControl(dom).click();
    assert.deepEqual(dateTexts(dom), before.slice().reverse());
    const url = new dom.window.URL(dom.window.location.href);
    assert.equal(url.searchParams.get('y'), '9999');
    assert.equal(url.searchParams.get('j'), '-1');
    assert.equal(url.searchParams.get('sort'), 'ascentdated');
});

// ClimbListC posts its sort back through buttons, records the served sort in
// HideSort, and ignores `sort=` in the URL.
const PERSONAL_URL = 'https://www.peakbagger.com/climber/climblistc.aspx?cid=40786';
const personalHtml = await readFile(new URL('../fixtures/pages/climber-ascents.html', import.meta.url), 'utf8');
const loadPostbackList = (servedSort: string, options: LoadPageOptions = {}, year = '2025') => loadPage('climber-ascents.html', {
    fixtures: PAGE_FIXTURES, url: PERSONAL_URL, ...options,
    prepare: page => {
        const converted = new DOMParser().parseFromString(postbackListHtml(personalHtml, { sort: servedSort, year }), 'text/html');
        page.window.document.body.innerHTML = converted.body.innerHTML;
        // Masking gave every row one date. Number them in served order.
        dataRows(page).forEach((row, index) => {
            row.cells[1]!.querySelector('a')!.textContent = `2025-${String(1 + Math.floor(index / 28)).padStart(2, '0')}-${String(1 + index % 28).padStart(2, '0')}`;
        });
        options.prepare?.(page);
    },
});
const isOldestFirst = (dates: string[]) => dates.every((date, index) => !index || dates[index - 1]! < date);

test('newest-first and header sorting work on a postback ClimbListC list', async () => {
    const dom = await loadPostbackList('AscentDate', { settings: { betaSortDateDesc: true } });
    await waitFor(dom, () => bar(dom));
    assert.ok(isOldestFirst(dateTexts(dom).reverse()), 'the list opens newest first');
    assert.equal(arrow(dom).textContent.trim(), '▼');
    assert.equal(table(dom).querySelectorAll('th button[onclick]').length, 0, 'no native sort button remains');
    sortControl(dom).click();
    assert.ok(isOldestFirst(dateTexts(dom)));
    assert.equal(dom.window.location.href, PERSONAL_URL,
        'rewriting the URL would drop a posted year or unit choice on reload');

    const elevations = () => dataRows(dom).map(row => parseFloat(row.cells[5]!.textContent.replace(/,/g, '')) || 0);
    tableSortControl(dom, 'Elev-Ft').click();
    assert.ok(new Set(elevations()).size > 1);
    assert.deepEqual(elevations(), elevations().slice().sort((a, b) => b - a), 'elevation sorts numerically, highest first');
});

test('every numeric postback column sorts as a number, highest first', async () => {
    const titles = (dom: Dom, labels: string[]) => labels.map(label => tableSortControl(dom, label).title);
    const dom = await loadPostbackList('AscentDate');
    await waitFor(dom, () => bar(dom));
    const labels = ['TR-Words', 'Elev-Ft', 'Prom-Ft', 'Gain-Ft', 'Mi'];
    assert.deepEqual(titles(dom, labels), labels.map(() => 'Sort descending.'));
    // The capture has no trip-total columns, so lend their keys to two others.
    const trip = await loadPostbackList('AscentDate', { prepare: page => {
        for (const [from, to] of [['VertUpFt', 'TripUpFt'], ['DistMi', 'TripMi']] as const) {
            page.window.document.querySelector(`th button[onclick*="${from}"]`)!.setAttribute('onclick', `ChangeSort('${to} desc'); `);
        }
    } });
    await waitFor(trip, () => bar(trip));
    assert.deepEqual(titles(trip, ['Gain-Ft', 'Mi']), ['Sort descending.', 'Sort descending.']);
});

test('a postback list trusts its served sort over the URL', async () => {
    const off = await loadPostbackList('AscentDate');
    await waitFor(off, () => bar(off));
    assert.ok(isOldestFirst(dateTexts(off)), 'with the setting off the served order stays');
    assert.equal(arrow(off).textContent.trim(), '▲');

    const linked = await loadPostbackList('AscentDate', { url: `${PERSONAL_URL}&sort=ascentdated` });
    await waitFor(linked, () => bar(linked));
    assert.ok(isOldestFirst(dateTexts(linked).reverse()), 'a newest-first URL the server ignored is honored');
    assert.equal(arrow(linked).textContent.trim(), '▼');

    for (const [served, expected] of [['AscentDate desc', '▼'], ['PeakName ', '']] as const) {
        const dom = await loadPostbackList(served, { settings: { betaSortDateDesc: true } });
        await waitFor(dom, () => bar(dom));
        assert.ok(isOldestFirst(dateTexts(dom)), `a list served by ${served} is not reordered`);
        assert.equal(arrow(dom).textContent.trim(), expected);
    }
});

test('a link to every year presses the page\'s All button once, and drops the request from the address', async () => {
    const ALL = `${PERSONAL_URL}&sort=ascentdated&j=-1&y=9999`;
    const load = async (url: string, year: string, removeButton = false) => {
        const pressed: string[] = [];
        const dom = await loadPostbackList('AscentDate', { url, prepare: page => {
            const all = page.window.document.querySelector<HTMLButtonElement>('#YearBtnAll')!;
            // The site's onclick posts the form. Record where it would go.
            all.addEventListener('click', () => pressed.push(page.window.document.querySelector('#Form1')!.getAttribute('action')!));
            if (removeButton) all.remove();
        } }, year);
        return { dom, pressed };
    };
    const landing = await load(ALL, '2025');
    await waitFor(landing.dom, () => landing.pressed.length);
    assert.equal(landing.pressed.length, 1);
    const target = new URL(landing.pressed[0]!);
    assert.deepEqual(Object.fromEntries(target.searchParams), { cid: '900001' }, 'the form keeps its own parameters except the year');
    assert.equal(bar(landing.dom), null, 'the outgoing page is left alone');

    for (const [url, year, removeButton] of [[ALL, '9999', false], [PERSONAL_URL, '2025', false], [ALL, '2025', true]] as const) {
        const page = await load(url, year, removeButton);
        await waitFor(page.dom, () => bar(page.dom));
        assert.deepEqual(page.pressed, []);
    }
});

test('an early postback sort click is held, then sorted here or handed back', async () => {
    // Hold DOMContentLoaded's work by clicking before the bundle starts it.
    for (const sortable of [true, false]) {
        const native: string[] = [];
        const dom = await loadPostbackList('AscentDate', { prepare: page => {
            const doc = page.window.document;
            const newest = table(page).querySelectorAll<HTMLButtonElement>('th button')[2]!;
            assert.equal(newest.getAttribute('onclick'), "ChangeSort('AscentDate desc'); ");
            newest.addEventListener('click', () => native.push('postback'));
            if (!sortable) dataRows(page).forEach(row => row.remove());
            Object.defineProperty(doc, 'readyState', { configurable: true, get: () => 'loading' });
        } });
        const newest = table(dom).querySelectorAll<HTMLButtonElement>('th button')[2]!;
        newest.click();
        assert.deepEqual(native, [], 'the native postback waits for the sorter');
        dom.window.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
        if (sortable) {
            await waitFor(dom, () => bar(dom));
            assert.ok(isOldestFirst(dateTexts(dom).reverse()));
            assert.deepEqual(native, []);
        } else {
            await waitFor(dom, () => native.length > 0);
            assert.deepEqual(native, ['postback'], 'a list the sorter declines keeps its native sort');
        }
    }
});

test('Buddy List sorts every displayed field without showing beta controls', async () => {
    const pageUrl = 'https://peakbagger.com/report/report.aspx?r=b&cid=900001';
    const dom = await loadPage('report-buddy-list.html', {
        fixtures: PAGE_FIXTURES,
        url: pageUrl
    });
    await waitFor(dom, () => dom.window.document.querySelectorAll('#RGridView .pbaf-table-sort').length === 6);

    const buddyTable = dom.window.document.querySelector<HTMLTableElement>('#RGridView')!;
    const rows = () => [...buddyTable.rows].slice(1);
    const controls = [...buddyTable.querySelectorAll<HTMLButtonElement>('.pbaf-table-sort')];
    const labels = controls.map(control => control.firstChild!.textContent!.trim());
    assert.deepEqual(labels, [
        'Climber', 'Ascent List', 'Ascent Date', 'Peak or Point', 'Elev-ft', 'Location'
    ]);
    assert.equal(bar(dom), null, 'the Buddy List must not show a beta filter or compact-view notice');
    assert.equal(buddyTable.dataset.bpbInstantSort, 'ready');
    assert.equal(tableSortControl(dom, 'Climber').closest('th')!.getAttribute('aria-sort'), 'ascending');

    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const valueAt = (row: Row, index: number) => {
        const text = row.cells[index]!.textContent.trim();
        return index === 4 ? parseFloat(text.replace(/,/g, '')) : text;
    };
    const compareAt = (left: string | number, right: string | number, index: number) => index === 4
        ? Number(left) - Number(right)
        : collator.compare(String(left), String(right));
    const isOrdered = <T, >(values: T[], compare: (left: T, right: T) => number) => values.every((value, index) =>
        index === 0 || compare(values[index - 1]!, value) <= 0
    );

    for (const [columnIndex, control] of controls.entries()) {
        control.click();
        const ariaSort = control.closest('th')!.getAttribute('aria-sort');
        assert.ok(ariaSort === 'ascending' || ariaSort === 'descending', `${labels[columnIndex]} did not activate`);
        const values = rows().map(row => valueAt(row, columnIndex));
        const direction = ariaSort === 'ascending' ? 1 : -1;
        assert.ok(isOrdered(values, (left, right) => direction * compareAt(left, right, columnIndex)),
            `${labels[columnIndex]} did not sort ${ariaSort}`);

        control.click();
        assert.notEqual(control.closest('th')!.getAttribute('aria-sort'), ariaSort,
            `${labels[columnIndex]} did not toggle direction`);
    }

    assert.equal(dom.window.location.href, pageUrl,
        'frontend Buddy sorting must not invent unsupported backend sort parameters');
});

test('Peak Lists sort every displayed field in place without showing beta controls', async () => {
    const pageUrl = 'https://www.peakbagger.com/list.aspx?lid=95005&sort=ascent&cid=900001&u=ft';
    const dom = await loadPage('list-peak-list.html', {
        fixtures: PAGE_FIXTURES,
        url: pageUrl
    });
    await waitFor(dom, () =>
        dom.window.document.querySelectorAll('table.gray:first-of-type .pbaf-table-sort').length === 8);

    const peakTable = dom.window.document.querySelector<HTMLTableElement>('table.gray');
    const rows = () => [...peakTable.rows]
        .filter(row => row.cells.length === 8 && row.cells[0].tagName === 'TD');
    const controls = [...peakTable.querySelectorAll<HTMLButtonElement>('.pbaf-table-sort')];
    const labels = controls.map(control => control.firstChild!.textContent!.trim());
    assert.deepEqual(labels, [
        'Rank', 'Peak', 'Elev-Ft', 'Range (Level 5)',
        'Prom-Ft', 'County', 'Ascents', 'Ascent Date'
    ]);
    assert.equal(bar(dom), null, 'Peak Lists must remain sorter-only');
    assert.equal(peakTable.dataset.bpbInstantSort, 'ready');
    assert.equal(tableSortControl(dom, 'Ascent Date').closest('th')!.getAttribute('aria-sort'), 'ascending');
    assert.equal(peakTable.querySelectorAll('th a[href]').length, 0);

    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const numericColumns = new Set([0, 2, 4, 6]);
    const dateValue = (text: string) => {
        const match = /(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?/.exec(text);
        return match
            ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)]
            : [0, 0, 0];
    };
    type Value = string | number | number[];
    const valueAt = (row: Row, index: number): Value => {
        const text = row.cells[index]!.textContent.trim();
        if (numericColumns.has(index)) return Number(text.replace(/[^\d.-]/g, ''));
        return index === 7 ? dateValue(text) : text;
    };
    const compare = (left: Value, right: Value): number => {
        if (Array.isArray(left) && Array.isArray(right)) {
            for (let index = 0; index < left.length; index++) {
                if (left[index] !== right[index]) return left[index]! - right[index]!;
            }
            return 0;
        }
        return typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right));
    };
    const isOrdered = (values: Value[], direction: number) => values.every((value, index) =>
        index === 0 || direction * compare(values[index - 1]!, value) <= 0);

    for (const [columnIndex, control] of controls.entries()) {
        control.click();
        const ariaSort = control.closest('th')!.getAttribute('aria-sort');
        const direction = ariaSort === 'ascending' ? 1 : -1;
        assert.ok(ariaSort === 'ascending' || ariaSort === 'descending',
            `${labels[columnIndex]} did not activate`);
        assert.ok(isOrdered(rows().map(row => valueAt(row, columnIndex)), direction),
            `${labels[columnIndex]} did not sort ${ariaSort}`);

        control.click();
        assert.notEqual(control.closest('th')!.getAttribute('aria-sort'), ariaSort,
            `${labels[columnIndex]} did not toggle direction`);
    }

    assert.equal(dom.window.location.href, pageUrl,
        'frontend Peak List sorting must preserve list, climber, unit, and served-sort parameters');
});

test('other report modes remain untouched despite the query-agnostic manifest match', async () => {
    const dom = await loadPage('report-buddy-list.html', {
        fixtures: PAGE_FIXTURES,
        url: 'https://peakbagger.com/report/report.aspx?r=p&cid=900001'
    });
    await new Promise(resolve => dom.window.setTimeout(resolve, 10));
    assert.equal(dom.window.document.querySelectorAll('.pbaf-table-sort').length, 0);
    assert.equal(dom.window.document.getElementById('RGridView').dataset.bpbInstantSort, undefined);
    assert.equal(bar(dom), null);
});

// --- Newest-ascents-first (betaSortDateDesc, default off) --------------------

const DEFAULT_RECENT = '2296-rainier-default-recent-year.html';
const DEFAULT_RECENT_URL = 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=2296';
const sortParam = (dom: Dom) => new dom.window.URL(dom.window.location.href).searchParams.get('sort');

test('newest-first flips a default oldest-first list to descending and rewrites the URL', async () => {
    const served = dateTexts(await loadPageWithBar(DEFAULT_RECENT, { url: DEFAULT_RECENT_URL }));

    const dom = await loadPageWithBar(DEFAULT_RECENT, {
        url: DEFAULT_RECENT_URL,
        settings: { betaSortDateDesc: true }
    });
    await waitFor(dom, () => sortParam(dom) === 'ascentdated');
    assert.deepEqual(dateTexts(dom), served.slice().reverse());
    assert.equal(arrow(dom).textContent.trim(), '▼');
});

test('newest-first off leaves the served oldest-first order untouched', async () => {
    const dom = await loadPageWithBar(DEFAULT_RECENT, { url: DEFAULT_RECENT_URL });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(sortParam(dom), null, 'no sort param is added when the setting is off');
    assert.equal(arrow(dom).textContent.trim(), '▲');
});

// Peakbagger carries the page's current sort into every year-navigation link,
// so the "All" (y=9999) link off a default list lands on sort=ascentdate — the
// site's default oldest-first order, which the setting exists to flip.
test('newest-first flips a list reached through the year navigation "All" link', async () => {
    const ALL_URL = 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=21500&sort=ascentdate&u=ft&y=9999';
    const served = dateTexts(await loadPageWithBar('21500-y9999-sort-ascentdate.html', { url: ALL_URL }));

    const dom = await loadPageWithBar('21500-y9999-sort-ascentdate.html', {
        url: ALL_URL,
        settings: { betaSortDateDesc: true }
    });
    await waitFor(dom, () => sortParam(dom) === 'ascentdated');
    assert.deepEqual(dateTexts(dom), served.slice().reverse());
    assert.equal(arrow(dom).textContent.trim(), '▼');
});

test('newest-first respects an explicit non-default URL sort and never rewrites it', async () => {
    const dom = await loadPageWithBar('8241-y9999-sort-quality.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=8241&u=ft&y=9999&sort=Quality',
        settings: { betaSortDateDesc: true }
    });
    await new Promise(resolve => setTimeout(resolve, 10)); // let a mis-firing flip land, if any
    assert.equal(sortParam(dom), 'Quality');
    assert.equal(tableSortControl(dom, 'Qlty').querySelector('.pbaf-sort-arrow').textContent.trim(), '▼');
    assert.equal(arrow(dom).textContent.trim(), '');
});

test('newest-first leaves an already-descending served page untouched', async () => {
    const dom = await loadPageWithBar('21500-y9998-sort-ascentdated.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=21500&u=ft&y=9998&sort=ascentdated',
        settings: { betaSortDateDesc: true }
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(sortParam(dom), 'ascentdated');
    assert.equal(arrow(dom).textContent.trim(), '▼');
});

test('a header sort captured before settings resolve wins over the auto-flip', async () => {
    const served = dateTexts(await loadPageWithBar(DEFAULT_RECENT, { url: DEFAULT_RECENT_URL }));

    // Hold the one settings read open so the sorter wires up (buttons replace
    // the native links) while the auto-flip is still pending.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const dom = await loadPage(DEFAULT_RECENT, {
        url: DEFAULT_RECENT_URL,
        settings: { betaSortDateDesc: true },
        prepare: page => {
            const realGet = page.chrome.storage.sync.get;
            page.chrome.storage.sync.get = async (...args) => { await gate; return realGet(...args); };
        }
    });
    await waitFor(dom, () => sortControl(dom));
    assert.equal(bar(dom), null, 'the bar waits on settings, which are still gated');

    // A native header anchor click the document-start guard captures and holds.
    const th = dom.window.document.createElement('th');
    th.innerHTML = '<a href="?pid=2296&sort=ascentdate&u=ft&y=9999">Ascent Date</a>';
    dom.window.document.body.appendChild(th);
    th.querySelector('a')!.dispatchEvent(
        new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    release();
    await waitFor(dom, () => bar(dom));
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.deepEqual(dateTexts(dom), served, 'the auto-flip must not reverse a user-chosen sort');
    assert.equal(sortParam(dom), null, 'the skipped auto-flip left the URL alone');
});

test('legacy orders migrate, synced orders win, and keyboard changes reach settings', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL,
        prepare: page => rememberFilterState(page, { peakOrder: ['beta', 'tr', 'gps', 'link', 'fav'], personalOrder: ['beta', 'link', 'tr', 'gps'] }) });
    await waitFor(dom, () => (dom.chrome._store.bpbSettings!.betaPeakFilterOrder as string[] | undefined)?.[0] === 'beta');
    assert.deepEqual(Array.from(dom.chrome._store.bpbSettings!.betaPeakFilterOrder as string[]), ['beta', 'tr', 'gps', 'link', 'fav', 'month']);
    assert.deepEqual(Array.from(dom.chrome._store.bpbSettings!.betaPersonalFilterOrder as string[]), ['beta', 'link', 'tr', 'gps', 'month']);
    await dom.chrome.storage.sync.set({ bpbSettings: { betaPeakFilterOrder: ['gps', 'fav', 'tr', 'link', 'beta'] } });
    await waitFor(dom, () => filterLabels(dom)[0] === 'GPS track');
    assert.deepEqual(filterLabels(dom), ['GPS track', 'Climbing buddies', 'Trip report', 'Link', 'Has beta']);
    chip(dom, 'Has beta').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
    await waitFor(dom, () => (dom.chrome._store.bpbSettings!.betaPeakFilterOrder as string[] | undefined)?.[3] === 'beta');
    assert.deepEqual(Array.from(dom.chrome._store.bpbSettings!.betaPeakFilterOrder as string[]), ['gps', 'fav', 'tr', 'beta', 'link', 'month']);
});

const ignoredStore = (cids: number[]) => ({ schemaVersion: 1, revision: 1,
    entries: cids.map(cid => ({ cid, name: 'Ignored', addedAt: 1 })) });
const utility = (dom: Dom, text: string) => [...bar(dom).querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent.startsWith(text))!;
test('ignored ascent disclosure keeps the count format and filter-match detail stable', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL,
        local: { bpbIgnoredClimbers: ignoredStore([customCids[0]!]) } });
    try {
        const total = dataRows(dom).length, hidden = total - visibleRows(dom).length;
        assert.ok(hidden > 0);
        assert.equal(status(dom), `Showing ${total - hidden} of ${total} ascents`);
        const button = utility(dom, 'Show ignored');
        const detail = bar(dom).querySelector('.bpb-report-status');
        assert.equal(detail.textContent, '');
        button.click();
        assert.equal(status(dom), `Showing ${total} of ${total} ascents`);
        assert.equal(detail.textContent, '');
        assert.equal(button.getAttribute('aria-description'), `${hidden} ignored ascents included; 0 hidden by ignore.`);
        button.click();
        assert.equal(status(dom), `Showing ${total - hidden} of ${total} ascents`);
        chip(dom, 'Has beta').click();
        const filterDetail = detail.textContent;
        button.click();
        assert.equal(detail.textContent, filterDetail);
    } finally { dom.window.close(); }
});
test('count slots reserve the digits needed when a reveal crosses nine to ten ascents', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL,
        local: { bpbIgnoredClimbers: ignoredStore([6723]) }, prepare: page => {
            const rows = dataRows(page), ignored = rows.find(row => rowCid(row) === 6723);
            assert.ok(ignored);
            const keep = new Set([ignored, ...rows.filter(row => rowCid(row) !== 6723).slice(0, 9)]);
            for (const row of rows) if (!keep.has(row)) row.remove();
        } });
    try {
        assert.equal(status(dom), 'Showing 9 of 10 ascents');
        const tableNode = table(dom), scroller = dom.window.document.querySelector('.pbaf-table-scroll');
        assert.equal(scroller.firstElementChild, tableNode);
        assert.equal(bar(dom).nextElementSibling, scroller);
        assert.equal(scroller.tabIndex, 0);
        assert.equal(scroller.getAttribute('aria-label'), 'Ascent list');
        assert.equal(bar(dom).querySelector('.pbaf-status').style.getPropertyValue('--pbaf-status-digits'), '2ch');
        const badgeWidths = [...bar(dom).querySelectorAll('.pbaf-count')].map(badge => badge.style.inlineSize);
        utility(dom, 'Show ignored').click();
        assert.equal(status(dom), 'Showing 10 of 10 ascents');
        assert.deepEqual([...bar(dom).querySelectorAll('.pbaf-count')].map(badge => badge.style.inlineSize), badgeWidths);
    } finally { dom.window.close(); }
});
test('an all-hidden list retains full-list recovery below the disclosure row', async () => {
    const cids = [...new Set([...smallFixture.matchAll(/climber\.aspx\?cid=(\d+)/gi)].map(match => Number(match[1])))];
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL,
        local: { bpbIgnoredClimbers: ignoredStore(cids) } });
    try {
        const total = dataRows(dom).length;
        const recovery = bar(dom).querySelector('.pbaf-result-utilities');
        const full = utility(dom, 'View full list'), toggle = utility(dom, 'Show ignored');
        assert.equal(visibleRows(dom).length, 0);
        assert.equal(full.hidden, false);
        assert.equal(recovery.hidden, false);
        toggle.click();
        assert.equal(visibleRows(dom).length, total);
        assert.equal(full.hidden, true);
        assert.equal(recovery.hidden, true);
        toggle.click(); full.click();
        assert.equal(visibleRows(dom).length, total);
        assert.equal(utility(dom, 'Restore filters').hidden, false);
        utility(dom, 'Restore filters').click();
        assert.equal(visibleRows(dom).length, 0);
        assert.equal(full.hidden, false);
    } finally { dom.window.close(); }
});
test('ignores compose with favorites, sorting, clear filters and temporary full-list recovery', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL, settings: { favoritesSource: 'custom' },
        local: { bpbIgnoredClimbers: ignoredStore([customCids[0]!]), [FAVORITES_KEY]: favoriteStore(customCids) } });
    const all = dataRows(dom).length;
    const ignored = dataRows(dom).filter(row => rowCid(row) === customCids[0]).length;
    assert.equal(visibleRows(dom).length, all - ignored);
    chip(dom, 'Fav climbers').click();
    assert.ok(visibleRows(dom).every(row => rowCid(row) === customCids[1]));
    utility(dom, 'Show ignored').click();
    assert.ok(visibleRows(dom).every(row => customCids.includes(rowCid(row)!)));
    sortControl(dom).click();
    assert.ok(visibleRows(dom).every(row => customCids.includes(rowCid(row)!)));
    dom.window.document.querySelector('.pbaf-reset').click();
    assert.equal(visibleRows(dom).length, all - ignored);
    await dom.chrome.storage.local.set({ [FAVORITES_KEY]: favoriteStore([]) });
    chip(dom, 'Fav climbers').click();
    assert.equal(visibleRows(dom).length, 0);
    const saved = dom.window.localStorage.getItem('pbAscentBetaFilter.v1');
    utility(dom, 'View full list').click();
    assert.equal(visibleRows(dom).length, all);
    assert.equal(dom.window.localStorage.getItem('pbAscentBetaFilter.v1'), saved);
    utility(dom, 'Hide ignored').click();
    assert.equal(visibleRows(dom).length, 0);
    utility(dom, 'View full list').click();
    dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true }));
    assert.equal(visibleRows(dom).length, 0);
    dom.window.close();
});
test('compact PeakAscents ignores authors while preserving its beta guidance', async () => {
    const options = { url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=2296',
        local: { bpbIgnoredClimbers: ignoredStore([38769]) } };
    const dom = await loadPageWithBar('ascent-ignored-compact.html', { ...options, fixtures: PAGE_FIXTURES });
    assert.equal(dom.window.document.querySelector('.pbaf-chip'), null);
    const hidden = dataRows(dom).filter(row => row.style.display === 'none');
    assert.ok(hidden.length > 0); assert.ok(hidden.every(row => rowCid(row) === 38769));
    utility(dom, 'Show ignored').click();
    assert.equal(visibleRows(dom).length, dataRows(dom).length);
    dom.window.close();
});

test('a compact list without dates can reset a reveal without clearing the remembered month', async () => {
    const dom = await loadPageWithBar('ascent-ignored-compact.html', {
        url: SMALL_URL, fixtures: PAGE_FIXTURES, local: { bpbIgnoredClimbers: ignoredStore([38769]) },
        prepare: page => {
            rememberFilterState(page, { month: '9' });
            table(page).rows[0]!.cells[1]!.textContent = 'Year';
        },
    });
    assert.equal(monthSelect(dom), null);
    assert.equal(resetButton(dom).getAttribute('aria-disabled'), 'true');
    utility(dom, 'Show ignored').click();
    assert.equal(resetButton(dom).getAttribute('aria-disabled'), 'false');
    resetButton(dom).click();
    assert.deepEqual(visibleRows(dom).map(rowCid), [900003]);
    assert.equal(JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!).month, '9');
    utility(dom, 'Show ignored').click();
    await dom.chrome.storage.local.set({ bpbIgnoredClimbers: { ...ignoredStore([]), revision: 2 } });
    await waitFor(dom, () => resetButton(dom).getAttribute('aria-disabled') === 'true');
    assert.equal(visibleRows(dom).length, 2);
});

test('changing the month ends a full-list override but respects an explicit Show ignored', async () => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL,
        local: { bpbIgnoredClimbers: ignoredStore([customCids[0]!]) } });
    const total = dataRows(dom).length;
    const ordinary = visibleRows(dom).length;
    assert.ok(ordinary < total);
    chooseMonth(dom, 'December');
    utility(dom, 'View full list').click();
    assert.equal(visibleRows(dom).length, total);
    chooseMonth(dom, 'All months');
    assert.equal(visibleRows(dom).length, ordinary, 'the temporary reveal ends with the override');
    utility(dom, 'Show ignored').click();
    chooseMonth(dom, 'September');
    chooseMonth(dom, 'All months');
    assert.equal(visibleRows(dom).length, total, 'an explicit reveal survives month changes');
});

test('compact month filtering respects ignored climbers without applying or clearing hidden chips', async () => {
    const dom = await loadPageWithBar('ascent-ignored-compact.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=2296', fixtures: PAGE_FIXTURES,
        local: { bpbIgnoredClimbers: ignoredStore([38769]) },
        prepare: page => {
            rememberFilterState(page, { gps: true, month: 'sep-nov' });
            dataRows(page)[1]!.cells[1]!.textContent = '2026-12-01';
        },
    });
    assert.equal(monthSelect(dom).selectedOptions[0]!.label, 'Sep–Nov');
    assert.equal(bar(dom).querySelector('.pbaf-month-grip'), null);
    assertResetPlacement(dom);
    assert.equal(visibleRows(dom).length, 0);
    const height = bar(dom).getBoundingClientRect().height;
    utility(dom, 'Show ignored').click();
    assert.deepEqual(visibleRows(dom).map(rowCid), [38769]);
    // Another tab changed the trip-report threshold after this page loaded.
    rememberFilterState(dom, { gps: true, minWords: 120, month: 'sep-nov' });
    chooseMonth(dom, 'Dec–Feb');
    assert.deepEqual(visibleRows(dom).map(rowCid), [900003]);
    assert.equal(bar(dom).getBoundingClientRect().height, height, 'ignored match detail must not rewrap the toolbar');
    chooseMonth(dom, 'All months');
    assert.equal(visibleRows(dom).length, 2);
    const saved = JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!);
    assert.equal(saved.gps, true);
    assert.equal(saved.minWords, 120);
    chooseMonth(dom, 'Sep–Nov');
    assert.equal(resetButton(dom).getAttribute('aria-disabled'), 'false');
    resetButton(dom).click();
    assert.equal(monthSelect(dom).value, '');
    assert.deepEqual(visibleRows(dom).map(rowCid), [900003]);
    assert.equal(resetButton(dom).getAttribute('aria-disabled'), 'true');
    const resetState = JSON.parse(dom.window.localStorage.getItem('pbAscentBetaFilter.v1')!);
    assert.equal(resetState.month, '');
    assert.equal(resetState.gps, true);
    assert.equal(resetState.minWords, 120);
    assert.equal(bar(dom).getBoundingClientRect().height, height);
});

test('choosing custom favorites while the Buddy account is unavailable updates the current list', async t => {
    const dom = await loadPageWithBar(SMALL, { url: SMALL_URL, settings: { favoritesSource: 'buddies' },
        local: { [FAVORITES_KEY]: favoriteStore(customCids) }, prepare: page => rememberFilterState(page, { fav: true }) });
    t.after(() => dom.window.close());
    await waitFor(dom, () => bar(dom).textContent.includes('could not be verified'));
    await dom.chrome.storage.sync.set({ bpbSettings: { favoritesSource: 'custom' } });
    await waitFor(dom, () => chip(dom, 'Fav climbers') && visibleRows(dom).length > 0);
    assert.equal(bar(dom).querySelector('.bpb-account-recovery').hidden, true);
});

test('date sorting hides sections belonging to a non-date served grouping', async () => {
    const dom = await loadPageWithBar(SMALL, { url: `${SMALL_URL}&sort=climber` });
    assert.ok(sectionRows(dom).length > 0, 'fixture includes native grouping rows');
    sortControl(dom).click();
    assert.ok(sectionRows(dom).every(row => row.hidden), 'native grouping must not label the newly sorted records');
    dom.window.close();
});
