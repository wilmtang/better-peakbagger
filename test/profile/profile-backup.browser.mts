// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evalBundle, trustedInput } from '../helpers/fixture-dom.mts';
import { loadPage, PAGE_FIXTURES, waitFor, type LoadedPage } from '../helpers/fixture-page.mts';
import type { StubMessage } from '../helpers/page-types.mts';
import { postbackListHtml } from '../helpers/postback-list.mts';
import { ALL_YEARS_WAIT_MS } from '../../src/peakbagger/ascent-list-scope.ts';
import { profileBackupCore as Core } from '../../src/profile/profile-backup-core.ts';

const PAGE_URL = 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=900001&j=-1&y=9999';
const YEAR_PAGE_URL = 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=900001&y=2024';
const editHtml = await readFile(new URL('../fixtures/pages/climber-ascentedit.html', import.meta.url), 'utf8');
const yearHtml = await readFile(new URL('../fixtures/pages/climber-ascents.html', import.meta.url), 'utf8');
// The archive is a single year, and masking gave the Edit and date links
// different IDs. Model the all-years response with consistent row identities.
const makeFullList = (doc: Document) => {
    const header = doc.querySelector('table.gray th')!.closest('tr')!;
    header.insertAdjacentHTML('afterend', '<tr><td colspan="14"><b><a name="20"></a>2020</b></td></tr>');
    doc.querySelector('h1')!.textContent = 'Ascent List for Alex Doe';
    for (const heading of doc.querySelectorAll('h2')) if (/year 2025 only/.test(heading.textContent)) heading.remove();
    for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[href*="y=2025"]')) {
        if (link.closest('th') || link.textContent.includes('Show List')) link.href = link.href.replace('y=2025', 'y=9999');
    }
    for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[href*="AscentEdit.aspx?aid="]')) {
        const ascent = link.closest('tr')!.querySelector<HTMLAnchorElement>('a[href*="/ascent.aspx?aid="]')!;
        link.href = ascent.href.replace('/ascent.aspx', '/AscentEdit.aspx');
    }
};
const fullDocument = new DOMParser().parseFromString(yearHtml, 'text/html');
makeFullList(fullDocument);
const listHtml = fullDocument.documentElement.outerHTML;

// What Peakbagger serves for an ascent that is not there: its signed-in frame.
const accountBar = /<div style="color:navy">&nbsp;Logged in:.*?<\/div>/s.exec(yearHtml)![0];
const gonePage = (aid: number | string) => '<!doctype html><html><head><title></title></head><body>'
    + `<form id="Form1" method="post" action="./ascent.aspx?aid=${aid}">${accountBar}<table><tr><td>Copyright 1987-2026</td></tr></table></form></body></html>`;
const isAscentRead = (url: RequestInfo | URL) => /\/climber\/ascent\.aspx$/i.test(new URL(String(url)).pathname);
const answer = (url: RequestInfo | URL, list: string) =>
    isAscentRead(url) ? gonePage(new URL(String(url)).searchParams.get('aid')!) : list;

const prepareRuntime = (dom: LoadedPage, handler: (message: StubMessage) => unknown) => {
    if (dom.window.location.href === PAGE_URL) makeFullList(dom.window.document as unknown as Document);
    dom.chrome.runtime.sendMessage = (message: StubMessage, callback?: (reply: unknown) => void) => {
        let response: unknown;
        if (message.type === 'TRUSTED_ACTION_ISSUE') response = { ok: true, token: 'activation-1' };
        else if (message.type === 'TRUSTED_ACTION_BEGIN') response = { ok: true, grantToken: 'grant-1' };
        else if (message.type === 'TRUSTED_ACTION_END') response = { ok: true };
        else response = handler(message);
        if (callback) callback(response);
        return Promise.resolve(response);
    };
};

test('preparation cancellation aborts the full-list read and a late list cannot start a newer workflow', async t => {
    const reads: { signal: AbortSignal; finish: () => void }[] = [], sent: string[] = [];
    const dom = await loadPage('climber-ascents.html', { fixtures: PAGE_FIXTURES, url: YEAR_PAGE_URL,
        bundles: ['content/profile-backup.js'], prepare: page => {
            const folders = Core.parseAscentList(page.window.document as unknown as Document, { url: PAGE_URL }).ascents.map(item => `2020-01-01-peak-a${item.aid}`);
            prepareRuntime(page, message => {
                sent.push(String(message.type ?? ''));
                if (message.type === 'GITHUB_BACKUP_STATUS') return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') return { ok: true, folders };
                return null;
            });
            page.window.fetch = ((url: RequestInfo | URL, options?: RequestInit) => new Promise(resolve => reads.push({ signal: options!.signal!,
                finish: () => resolve({ ok: true, status: 200, url: String(url), headers: { get: () => 'text/html' }, text: async () => listHtml }) }))) as unknown as typeof fetch;
        } });
    t.after(() => dom.window.close());
    const panel = () => dom.window.document.getElementById('bpb-profile-backup');
    await waitFor(dom, () => panel()?.querySelector('.bpb-profile-primary'));
    await trustedInput(panel().querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => reads.length === 1);
    const cancel = [...panel().querySelectorAll('button')].find(button => button.textContent === 'Cancel')!;
    cancel.focus(); cancel.click();
    assert.equal(reads[0]!.signal.aborted, true);
    assert.equal(panel().getAttribute('aria-busy'), 'false');
    assert.equal(dom.window.document.activeElement, panel().querySelector('.bpb-profile-primary'));
    await trustedInput(panel().querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => reads.length === 2);
    reads[0]!.finish();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(panel().textContent ?? '', /Preparing backup/);
    assert.equal(sent.filter(type => type === 'GITHUB_BACKUP_PROFILE_STATUS').length, 0);
    reads[1]!.finish();
    await waitFor(dom, () => /backup complete/.test(panel().textContent ?? ''));
    assert.equal(sent.filter(type => type === 'GITHUB_BACKUP_PROFILE_STATUS').length, 1);
    assert.equal(sent.includes('GITHUB_BACKUP_PROFILE_BATCH'), false);
});

test('cancelled repository preflight cannot start a runner or consume a newer preparation', async t => {
    const preflights: ((value: unknown) => void)[] = [], sent: string[] = [];
    let reads = 0;
    const dom = await loadPage('climber-ascents.html', { fixtures: PAGE_FIXTURES, url: PAGE_URL,
        bundles: ['content/profile-backup.js'], prepare: page => {
            prepareRuntime(page, message => {
                sent.push(String(message.type ?? ''));
                if (message.type === 'GITHUB_BACKUP_STATUS') return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') return new Promise(resolve => preflights.push(resolve));
                return null;
            });
            page.window.fetch = (async () => { reads++; throw new Error('a cancelled runner must not read ascents'); }) as unknown as typeof fetch;
        } });
    t.after(() => dom.window.close());
    const panel = () => dom.window.document.getElementById('bpb-profile-backup');
    await waitFor(dom, () => panel()?.querySelector('.bpb-profile-primary'));
    await trustedInput(panel().querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => preflights.length === 1);
    [...panel().querySelectorAll('button')].find(button => button.textContent === 'Cancel')!.click();
    await trustedInput(panel().querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => preflights.length === 2);
    preflights[0]!({ ok: true, folders: [] }); await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(panel().textContent ?? '', /Preparing backup/);
    assert.equal(reads, 0);
    dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true }));
    preflights[1]!({ ok: true, folders: [] }); await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(panel().textContent ?? '', /Back up your ascents and TRs/);
    assert.equal(reads, 0);
    assert.equal(sent.includes('GITHUB_BACKUP_PROFILE_BATCH'), false);
});

test('owned lists show a restrained full-profile backup entry point', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: YEAR_PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => prepareRuntime(page, message => message.type === 'GITHUB_BACKUP_STATUS'
            ? { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } }
            : null),
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    const panel = dom.window.document.getElementById('bpb-profile-backup');
    assert.match(panel.textContent ?? '', /Back up your ascents and TRs/);
    assert.match(panel.textContent ?? '', /every ascent and its TR from every year/);
    assert.match(panel.textContent ?? '', /even when this page shows only one year/);
    assert.match(panel.textContent ?? '', /me\/backup/);
    assert.equal(panel.querySelector('.bpb-profile-primary').textContent, 'Back up all ascents and TRs');
    assert.equal(panel.getAttribute('aria-label'), 'Ascent and TR backup');

    [...panel.querySelectorAll('button')].find(control => control.textContent === 'Refresh all')!.click();
    assert.match(panel.textContent ?? '', /Refresh all ascents and TRs\?/);
    assert.match(panel.textContent ?? '', /every ascent and its TR from every year/);
    assert.match(panel.textContent ?? '', /groups of up to 10/);
});

test('a synthetic host-page click cannot start a profile backup workflow', async () => {
    const sent: StubMessage[] = [];
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            page.chrome.runtime.sendMessage = (message: StubMessage) => {
                sent.push(message);
                return Promise.resolve(message.type === 'GITHUB_BACKUP_STATUS'
                    ? { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } }
                    : null);
            };
        },
    });
    await waitFor(dom, () => dom.window.document.querySelector('.bpb-profile-primary'));
    sent.length = 0;

    dom.window.document.querySelector('.bpb-profile-primary').click();
    await new Promise(resolve => dom.window.setTimeout(resolve, 20));

    assert.deepEqual(sent, []);
    assert.match(dom.window.document.getElementById('bpb-profile-backup').textContent ?? '',
        /Back up your ascents and TRs/);
});

test('profile backup keeps a retry surface when worker availability is unknown', async () => {
    let workerAvailable = false;
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: YEAR_PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            page.chrome.runtime.sendMessage = (message: StubMessage) => {
                if (message.type !== 'GITHUB_BACKUP_STATUS') return Promise.resolve(null);
                return workerAvailable
                    ? Promise.resolve({
                        enabled: true,
                        connected: true,
                        scope: 'original-connection', repo: { fullName: 'me/backup' },
                    })
                    : Promise.reject(new Error('worker unavailable'));
            };
        },
    });
    await waitFor(dom, () => /temporarily unavailable/.test(
        dom.window.document.getElementById('bpb-profile-backup')?.textContent || ''));
    const panel = dom.window.document.getElementById('bpb-profile-backup');
    assert.match(panel.textContent ?? '', /ascent list is unchanged/);

    workerAvailable = true;
    [...panel.querySelectorAll('button')].find(control => control.textContent === 'Try again')!.click();
    await waitFor(dom, () => /Back up your ascents and TRs/.test(panel.textContent ?? ''));
    assert.match(panel.textContent ?? '', /me\/backup/);
});

test('profile backup stays absent when the worker confirms the feature is disabled', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: YEAR_PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => prepareRuntime(page, () => ({ enabled: false, connected: false })),
    });
    await new Promise(resolve => dom.window.setTimeout(resolve, 20));
    assert.equal(dom.window.document.getElementById('bpb-profile-backup'), null);
});

test('profile backup stays above an already-rendered beta filter', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: YEAR_PAGE_URL,
        bundles: ['content/ascent-filter.js'],
        prepare: page => prepareRuntime(page, message => message.type === 'GITHUB_BACKUP_STATUS'
            ? { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } }
            : null),
    });
    await waitFor(dom, () => dom.window.document.getElementById('pbaf-bar'));
    await evalBundle(dom.window, 'content/profile-backup.js');
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));

    const panel = dom.window.document.getElementById('bpb-profile-backup');
    const filter = dom.window.document.getElementById('pbaf-bar');
    assert.equal(panel.nextElementSibling, filter);
});

for (const [scenario, html] of [
    ['signed-in navigation only', yearHtml.split('<h1>Ascent List')[0]],
    ['one year', yearHtml],
    ['missing date id', listHtml.replace('ascent.aspx?aid=9100001', 'ascent.aspx?aid=bad')],
    ['mismatched edit', listHtml.replace('AscentEdit.aspx?aid=9100001', 'AscentEdit.aspx?aid=999')],
    ['duplicate id', listHtml.replaceAll('aid=9100003', 'aid=9100001')],
    ['table error', listHtml.replace('>2020</b>', '>Unable to load ascents</b>')],
    ['truncated list', listHtml.split('Sample Peak 2')[0]],
    ['redirect', listHtml],
    ['incomplete current page', yearHtml],
]) {
    test(`cleanup refuses an unverified ascent list (${scenario})`, async t => {
        let confirmations = 0;
        const dom = await loadPage('climber-ascents.html', {
            fixtures: PAGE_FIXTURES, url: scenario === 'incomplete current page' ? PAGE_URL : YEAR_PAGE_URL,
            bundles: ['content/profile-backup.js'],
            prepare: page => {
                prepareRuntime(page, message => {
                    if (message.type === 'GITHUB_BACKUP_STATUS') return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                    if (message.type === 'GITHUB_ASCENT_DELETE_PENDING') return { ok: true, aids: [3273892] };
                    if (message.type === 'GITHUB_ASCENT_DELETE_CONFIRM') {
                        confirmations++;
                        return { ok: true, confirmed: true, result: { noOp: true } };
                    }
                    return null;
                });
                if (scenario === 'incomplete current page') page.window.document.querySelector('h2').textContent = 'List is for the year 2025 only';
                page.window.fetch = (async (url: RequestInfo | URL) => ({
                    status: 200, ok: true, url: scenario === 'redirect' ? YEAR_PAGE_URL : String(url),
                    headers: new Headers(), text: async () => html,
                })) as unknown as typeof fetch;
            },
        });
        t.after(() => dom.window.close());
        const result = () => dom.window.document.getElementById('bpb-profile-backup')?.textContent || '';
        await waitFor(dom, () => confirmations || result().includes('GitHub cleanup needs attention'));
        assert.equal(confirmations, 0, 'incomplete evidence must never authorize removal');
        assert.match(result(), /GitHub cleanup needs attention/);
    });
}

test('a same-tab deletion intent is confirmed against the complete owner list before GitHub cleanup', async () => {
    const confirmations: (StubMessage & { aid: number; climberId: number; pageComplete: boolean; allAscentIds: number[] })[] = [];
    let requestedUrl = '';
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: YEAR_PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                }
                if (message.type === 'GITHUB_ASCENT_DELETE_PENDING') {
                    return { ok: true, aids: [3273892] };
                }
                if (message.type === 'GITHUB_ASCENT_DELETE_CONFIRM') {
                    confirmations.push(message as typeof confirmations[number]);
                    return {
                        ok: true,
                        confirmed: true,
                        result: {
                            noOp: false,
                            removedFileCount: 3,
                            commitUrl: 'https://github.com/me/backup/commit/D1',
                        },
                    };
                }
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => {
                if (!isAscentRead(url)) requestedUrl = String(url);
                return {
                    ok: true,
                    status: 200,
                    url: String(url),
                    headers: { get: () => null },
                    text: async () => answer(url, listHtml),
                };
            }) as unknown as typeof fetch;
        },
    });

    await waitFor(dom, () => /GitHub backup files removed/.test(
        dom.window.document.getElementById('bpb-profile-backup')?.textContent || ''));
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0]!.aid, 3273892);
    assert.equal(confirmations[0]!.climberId, 900001);
    assert.equal(confirmations[0]!.pageComplete, true);
    assert.ok(confirmations[0]!.allAscentIds.includes(9100001));
    assert.ok(!confirmations[0]!.allAscentIds.includes(3273892));
    assert.equal(new URL(requestedUrl).searchParams.get('y'), '9999');
    assert.equal(new URL(requestedUrl).searchParams.get('j'), '-1');
    assert.match(dom.window.document.getElementById('bpb-profile-backup').textContent ?? '',
        /Git history and your own files remain/);
    assert.equal(
        dom.window.document.querySelector('#bpb-profile-backup a[href="https://github.com/me/backup/commit/D1"]')?.textContent,
        'View commit',
    );
});

// The live page ignores `y=`: it serves one year until its form asks for more.
const postbackYear = postbackListHtml(yearHtml);
const postbackAll = postbackListHtml(yearHtml, { year: '9999' });
const yearHeading = '<h2>List is for the year 2025 only - Click "All" below to see all ascents.</h2>';
const loadPostback = async (shown: string, reply: string, {
    url = 'https://www.peakbagger.com/climber/climblistc.aspx?cid=900001', aids = [3273892], ascent = gonePage(3273892),
    bundles = ['content/profile-backup.js'], prepare = undefined as ((page: LoadedPage) => void) | undefined,
} = {}) => {
    const sent: StubMessage[] = [], reads: { url: string; init: RequestInit }[] = [];
    const dom = await loadPage('climber-ascents.html', { fixtures: PAGE_FIXTURES, url, bundles, prepare: page => {
        page.window.document.body.innerHTML = new DOMParser().parseFromString(shown, 'text/html').body.innerHTML;
        prepareRuntime(page, message => {
            sent.push(message);
            if (message.type === 'GITHUB_BACKUP_STATUS') return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
            if (message.type === 'GITHUB_ASCENT_DELETE_PENDING') return { ok: true, aids };
            if (message.type === 'GITHUB_ASCENT_DELETE_CONFIRM') return { ok: true, confirmed: true, result: { noOp: true } };
            if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') {
                return { ok: true, folders: [9100001, 9200001].flatMap(first =>
                    Array.from({ length: 80 }, (_, index) => `2020-01-01-peak-a${first + index}`)) };
            }
            return null;
        });
        page.window.fetch = (async (target: RequestInfo | URL, init: RequestInit) => {
            reads.push({ url: String(target), init });
            return { status: 200, ok: true, url: String(target), headers: new Headers(),
                text: async () => isAscentRead(target) ? ascent : reply };
        }) as unknown as typeof fetch;
        prepare?.(page);
    } });
    return { dom, reads, panel: () => dom.window.document.getElementById('bpb-profile-backup')?.textContent || '',
        confirmed: () => sent.filter(message => message.type === 'GITHUB_ASCENT_DELETE_CONFIRM'), sent };
};
const assertAllYearsPost = (read: { url: string; init: RequestInit }) => {
    assert.equal(read.init.method, 'POST');
    assert.equal(read.init.redirect, 'error');
    const body = new URLSearchParams(String(read.init.body));
    assert.equal(body.get('__EVENTTARGET'), 'YearBtn');
    assert.equal(body.get('HideYear'), '9999');
    assert.equal(body.get('HideSort'), 'AscentDate');
    assert.equal(body.get('__VIEWSTATE'), 'synthetic-viewstate');
    assert.equal(body.get('__EVENTVALIDATION'), 'synthetic-validation');
};

test('a postback year page asks its form for every year before cleanup or backup', async t => {
    for (const [scenario, shown] of [['one year', postbackYear],
        ['a short list under a one-year heading', postbackAll.replace('</h1>', `</h1>${yearHeading}`)]] as const) {
        const cleanup = await loadPostback(shown, postbackAll);
        t.after(() => cleanup.dom.window.close());
        await waitFor(cleanup.dom, () => /GitHub backup was already clear/.test(cleanup.panel()));
        assertAllYearsPost(cleanup.reads[0]!);
        assert.deepEqual(cleanup.reads.slice(1).map(read => read.url), ['https://www.peakbagger.com/climber/ascent.aspx?aid=3273892']);
        const ids = cleanup.confirmed()[0]!.allAscentIds as number[];
        assert.equal(ids.length, 45, scenario);
        assert.ok(ids.includes(9200007), 'the ascents of other years are reported');
    }
    const backup = await loadPostback(postbackYear, postbackAll, { aids: [] });
    t.after(() => backup.dom.window.close());
    await waitFor(backup.dom, () => backup.dom.window.document.querySelector('.bpb-profile-primary'));
    await trustedInput(backup.dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(backup.dom, () => /backup complete/.test(backup.panel()));
    assert.match(backup.panel(), /skipped 45/);
    assertAllYearsPost(backup.reads[0]!);
});

test('an open all-years page serves a backup, but never proves a deletion', async t => {
    // This page predates the ascent now being deleted.
    const cleanup = await loadPostback(postbackAll, postbackYear);
    t.after(() => cleanup.dom.window.close());
    await waitFor(cleanup.dom, () => /GitHub cleanup needs attention/.test(cleanup.panel()));
    assertAllYearsPost(cleanup.reads[0]!);
    assert.equal(cleanup.confirmed().length, 0);

    const backup = await loadPostback(postbackAll, 'unused', { aids: [] });
    t.after(() => backup.dom.window.close());
    await waitFor(backup.dom, () => backup.dom.window.document.querySelector('.bpb-profile-primary'));
    await trustedInput(backup.dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(backup.dom, () => /backup complete/.test(backup.panel()));
    assert.equal(backup.reads.length, 0);
});

test('cleanup refuses a postback reply that does not prove every year', async t => {
    const echoed = postbackYear.replace('id="HideYear" value="2025"', 'id="HideYear" value="9999"');
    const noHeading = (html: string) => html.replace(/<h2>List is for the year[^<]*<\/h2>/, '');
    const noYearTitle = (html: string) => html.replace(' - 2025</h1>', '</h1>');
    for (const [scenario, reply] of [
        ['the year field alone', postbackAll.replace('id="HideYear" value="9999"', 'id="HideYear" value="2025"')],
        ['one year without its headings', noYearTitle(noHeading(postbackYear))],
        ['the one-year heading alone', postbackAll.replace('</h1>', `</h1>${yearHeading}`)],
        ['the one-year title alone', postbackAll.replace('</h1>', ' - 2025</h1>')],
        ['one year of rows alone', noYearTitle(noHeading(echoed))],
        ['one missing year', postbackAll.replace('<b>2016</b>', '<b>2020</b>')],
        ['no rows at all', postbackAll.replace(/(<th>.*?<\/tr>).*?(<\/table>)/s, '$1$2')],
        ['year field missing', postbackAll.replace('id="HideYear"', 'id="Other"')],
        ['another climber\'s form', postbackAll.replace('climblistc.aspx?cid=900001"', 'climblistc.aspx?cid=900002"')],
        ['truncated list', postbackAll.split('Sample Peak 2')[0]!],
    ] as const) {
        assert.ok(reply !== postbackAll && reply !== postbackYear, scenario);
        const page = await loadPostback(postbackYear, reply);
        t.after(() => page.dom.window.close());
        await waitFor(page.dom, () => page.confirmed().length || /GitHub cleanup needs attention/.test(page.panel()));
        assert.equal(page.confirmed().length, 0, scenario);
        assert.equal(page.reads.length, 1, `${scenario}: the list itself must be refused`);
    }
});

test('cleanup needs Peakbagger to serve the missing ascent as gone', async t => {
    const gone = gonePage(3273892);
    for (const [scenario, ascent] of [
        ['the ascent is still there', gone.replace('<title></title>', '<title>Ascent of Sample Peak</title>')
            .replace('<table>', '<h1>Ascent of Sample Peak on 2025-01-01</h1><a href="/peak.aspx?pid=1">Sample Peak</a><table>')],
        ['an error page', gone.replace('<title></title>', '<title>Error</title>')],
        ['a heading only', gone.replace('<table>', '<h2>Try again later</h2><table>')],
        ['a peak link only', gone.replace('<table>', '<a href="/peak.aspx?pid=1">Sample Peak</a><table>')],
        ['another ascent', gonePage(3273893)],
        ['another climber', gone.replaceAll('cid=900001', 'cid=900002')],
        ['signed out', gone.replace(accountBar, '')],
        ['a truncated page', gone.split('Copyright')[0]!],
    ] as const) {
        assert.notEqual(ascent, gone, scenario);
        const page = await loadPostback(postbackYear, postbackAll, { ascent });
        t.after(() => page.dom.window.close());
        await waitFor(page.dom, () => page.confirmed().length || /GitHub cleanup needs attention/.test(page.panel()));
        assert.equal(page.confirmed().length, 0, scenario);
        assert.match(page.panel(), /did not confirm that this ascent is gone/, scenario);
    }
});

test('an all-years landing leaves pending cleanup to the page that replaces it, unless none comes', async t => {
    // Either script can run first, and the filter's click changes HideYear.
    for (const bundles of [['content/profile-backup.js'], ['content/ascent-filter.js', 'content/profile-backup.js']]) {
        const waits: (() => void)[] = [];
        const page = await loadPostback(postbackYear, postbackAll, { url: PAGE_URL, bundles, prepare: loaded => {
            const doc = loaded.window.document;
            doc.querySelector('#YearBtnAll')!.addEventListener('click', () => {
                doc.querySelector<HTMLInputElement>('#HideYear')!.value = '9999';
            });
            const native = loaded.window.setTimeout.bind(loaded.window);
            loaded.window.setTimeout = ((callback: () => void, delay = 0, ...args: unknown[]) => {
                if (delay !== ALL_YEARS_WAIT_MS) return native(callback, delay, ...args);
                waits.push(callback);
                return 0;
            }) as typeof setTimeout;
        } });
        t.after(() => page.dom.window.close());
        const github = () => page.sent.filter(message => String(message.type).startsWith('GITHUB_'));
        await waitFor(page.dom, () => waits.length === bundles.length);
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepEqual(github(), []);
        assert.equal(page.reads.length, 0);
        waits.forEach(resume => resume());
        await waitFor(page.dom, () => page.confirmed().length);
        if (bundles.length > 1) await waitFor(page.dom, () => page.dom.window.document.getElementById('pbaf-bar'));
    }
});

test('a deletion intent keeps GitHub unchanged when Peakbagger still lists the ascent', async () => {
    let confirmation: (StubMessage & { allAscentIds: number[] }) | null = null;
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/ascent-filter.js'],
        prepare: page => {
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                }
                if (message.type === 'GITHUB_ASCENT_DELETE_PENDING') return { ok: true, aids: [9100001] };
                if (message.type === 'GITHUB_ASCENT_DELETE_CONFIRM') {
                    confirmation = message as typeof confirmation;
                    return { ok: true, confirmed: false, reason: 'still-present' };
                }
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => ({
                status: 200, ok: true, url: String(url), headers: new Headers(), text: async () => listHtml,
            })) as unknown as typeof fetch;
        },
    });

    await waitFor(dom, () => dom.window.document.querySelector('table.gray .pbaf-date-sort'));
    await evalBundle(dom.window, 'content/profile-backup.js');
    await waitFor(dom, () => /GitHub was not changed/.test(
        dom.window.document.getElementById('bpb-profile-backup')?.textContent || ''));
    assert.ok(confirmation!.allAscentIds.includes(9100001));
    assert.match(dom.window.document.getElementById('bpb-profile-backup').textContent ?? '',
        /Peakbagger still lists this ascent/);
});

test('deleting the final ascent can still mount cleanup on an empty owner list', async () => {
    let confirmedIds: number[] | null = null;
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            const empty = new DOMParser().parseFromString(listHtml, 'text/html');
            for (const row of empty.querySelectorAll('table.gray tr')) {
                if (row.querySelector('a[href*="/ascent.aspx?aid="]')) row.remove();
            }
            page.window.fetch = (async (url: RequestInfo | URL) => ({
                status: 200, ok: true, url: String(url), headers: new Headers(),
                text: async () => answer(url, empty.documentElement.outerHTML),
            })) as unknown as typeof fetch;
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                }
                if (message.type === 'GITHUB_ASCENT_DELETE_PENDING') return { ok: true, aids: [3273892] };
                if (message.type === 'GITHUB_ASCENT_DELETE_CONFIRM') {
                    confirmedIds = message.allAscentIds as number[];
                    return { ok: true, confirmed: true, result: { noOp: true, removedFileCount: 0 } };
                }
                return null;
            });
        },
    });

    await waitFor(dom, () => /GitHub backup was already clear/.test(
        dom.window.document.getElementById('bpb-profile-backup')?.textContent || ''));
    assert.deepEqual(Array.from(confirmedIds!), []);
});

test('public or mismatched climber lists never show profile backup', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=123',
        bundles: ['content/profile-backup.js'],
        prepare: page => prepareRuntime(page, () => ({ enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } })),
    });
    await new Promise(resolve => dom.window.setTimeout(resolve, 20));
    assert.equal(dom.window.document.getElementById('bpb-profile-backup'), null);
});

test('starting from a one-year page fetches the owner\'s complete all-years list', async () => {
    let requestedUrl = '';
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: YEAR_PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            const folders = [...page.window.document.querySelectorAll('a[href*="/ascent.aspx?aid="]')]
                .map(anchor => `ascent-a${new page.window.URL(anchor.href).searchParams.get('aid')}`);
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                }
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') return { ok: true, folders };
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => {
                requestedUrl = String(url);
                return {
                    ok: true,
                    status: 200,
                    url: requestedUrl,
                    headers: { get: () => null },
                    text: async () => listHtml,
                };
            }) as unknown as typeof fetch;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    await trustedInput(dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => requestedUrl);

    const requested = new URL(requestedUrl);
    assert.equal(requested.searchParams.get('cid'), '900001');
    assert.equal(requested.searchParams.get('j'), '-1');
    assert.equal(requested.searchParams.get('y'), '9999');
});

test('profile preflight shows GitHub\'s specific failure detail', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => prepareRuntime(page, message => {
            if (message.type === 'GITHUB_BACKUP_STATUS') {
                return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
            }
            if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') {
                return { ok: false, error: { code: 'unknown', message: 'Repository service is temporarily unavailable.' } };
            }
            return null;
        }),
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    await trustedInput(dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => /Repository service is temporarily unavailable/.test(
        dom.window.document.getElementById('bpb-profile-backup').textContent ?? ''));
    assert.doesNotMatch(dom.window.document.getElementById('bpb-profile-backup').textContent ?? '', /something went wrong/i);
});

test('a blocked list-check tab keeps its Peakbagger URL visible and can be retried', async () => {
    let allowOpen = false;
    let openArgs: unknown[] | null = null;
    let navigatedTo: string | null = null;
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: YEAR_PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            prepareRuntime(page, message => message.type === 'GITHUB_BACKUP_STATUS'
                ? { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } }
                : null);
            page.window.fetch = (async (url: RequestInfo | URL) => ({
                ok: false,
                status: 403,
                url: String(url),
                headers: { get: (name: string) => /cf-mitigated/i.test(name) ? 'challenge' : null },
                text: async () => '<html><title>Just a moment...</title></html>',
            })) as unknown as typeof fetch;
            page.window.open = ((...args: unknown[]) => {
                openArgs = args;
                if (!allowOpen) return null;
                return {
                    opener: page.window,
                    location: { replace: (url: string) => { navigatedTo = url; } },
                    close() {},
                };
            }) as unknown as typeof window.open;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    const panel = dom.window.document.getElementById('bpb-profile-backup');
    await trustedInput(panel.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => /asking for a human check/.test(panel.textContent ?? ''));
    [...panel.querySelectorAll('button')].find(control => control.textContent === 'Open check')!.click();
    await waitFor(dom, () => /check tab could not be opened/.test(panel.textContent ?? ''));

    const fallback = panel.querySelector('.bpb-profile-challenge-link');
    assert.equal(fallback.href, Core.fullListUrl(YEAR_PAGE_URL));
    assert.equal(fallback.textContent, Core.fullListUrl(YEAR_PAGE_URL));
    assert.deepEqual(openArgs, ['about:blank', '_blank']);

    allowOpen = true;
    [...panel.querySelectorAll('button')].find(control => control.textContent === 'Open check')!.click();
    assert.equal(navigatedTo, Core.fullListUrl(YEAR_PAGE_URL));
});

test('a thrown ascent-check opening keeps the paused runner recoverable', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                }
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') {
                    return { ok: true, enabled: true, connected: true, folders: [] };
                }
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => ({
                ok: false,
                status: 403,
                url: String(url),
                headers: { get: (name: string) => /cf-mitigated/i.test(name) ? 'challenge' : null },
                text: async () => '<html><title>Just a moment...</title></html>',
            })) as unknown as typeof fetch;
            page.window.open = () => { throw new Error('popup unavailable'); };
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    const panel = dom.window.document.getElementById('bpb-profile-backup');
    await trustedInput(panel.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => /interrupted ascent will be retried/.test(panel.textContent ?? ''));
    [...panel.querySelectorAll('button')].find(control => control.textContent === 'Open check')!.click();
    await waitFor(dom, () => /check tab could not be opened/.test(panel.textContent ?? ''));

    const fallback = panel.querySelector('.bpb-profile-challenge-link');
    assert.match(fallback.href, /\/climber\/AscentEdit\.aspx\?aid=9100001$/i);
    assert.ok([...panel.querySelectorAll('button')].some(control => control.textContent === 'Resume'));
    assert.ok([...panel.querySelectorAll('button')].some(control => control.textContent === 'Cancel'));
});

test('a changed connection requires a new review before retrying profile preflight', async () => {
    let checks = 0;
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES, url: PAGE_URL, bundles: ['content/profile-backup.js'],
        prepare: page => prepareRuntime(page, message => {
            if (message.type === 'GITHUB_BACKUP_STATUS') {
                const scope = checks ? 'new' : 'old';
                return { enabled: true, connected: true, scope, repo: { fullName: `me/${scope}` } };
            }
            if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') {
                checks++;
                return { ok: false, error: { code: 'superseded' } };
            }
            return null;
        }),
    });
    const panel = () => dom.window.document.getElementById('bpb-profile-backup');
    await waitFor(dom, () => panel()?.textContent?.includes('me/old'));
    await trustedInput(dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => panel()?.textContent?.includes('Try again'));
    await trustedInput(panel()!.querySelector('button'), { type: 'click' });
    await waitFor(dom, () => panel()?.textContent?.includes('me/new'));
    assert.equal(checks, 1);
});

test('one missing ascent is fetched from its edit form and sent as a direct profile snapshot', async () => {
    const sent: StubMessage[] = [];
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            const aids = [...page.window.document.querySelectorAll('a[href*="/ascent.aspx?aid="]')]
                .map(anchor => Number(new page.window.URL(anchor.href).searchParams.get('aid')));
            const existing = aids.slice(1).map(aid => `2020-01-01-peak-a${aid}`);
            prepareRuntime(page, message => {
                sent.push(message);
                if (message.type === 'GITHUB_BACKUP_STATUS') return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') return { ok: true, enabled: true, connected: true, folders: existing };
                if (message.type === 'GITHUB_BACKUP_PROFILE_BATCH') return { ok: true, result: { count: (message.entries as unknown[]).length } };
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => ({
                ok: true,
                status: 200,
                url: String(url),
                headers: { get: () => null },
                text: async () => editHtml,
            })) as unknown as typeof fetch;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    await trustedInput(dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => /Ascent and TR backup complete/.test(dom.window.document.getElementById('bpb-profile-backup').textContent ?? ''));

    const push = sent.find(message => message.type === 'GITHUB_BACKUP_PROFILE_BATCH') as StubMessage & {
        entries: { aid: number; gpx: string | null; snapshot: { ascent: { id: number; date: string }; peak: { id: number; name: string } } }[];
    };
    assert.ok(push);
    assert.equal(sent.find(message => message.type === 'GITHUB_BACKUP_PROFILE_STATUS')?.scope, 'original-connection');
    assert.equal(push.scope, 'original-connection');
    assert.equal(push.entries.length, 1);
    assert.equal(push.entries[0]!.aid, 9100001);
    assert.equal(push.entries[0]!.snapshot.ascent.id, 9100001);
    assert.equal(push.entries[0]!.snapshot.ascent.date, '2020-01-01');
    assert.equal(push.entries[0]!.snapshot.peak.id, 990001);
    assert.equal(push.entries[0]!.snapshot.peak.name, 'Sample Peak 1');
    assert.equal(push.entries[0]!.gpx, null);
    assert.equal(push.grantToken, 'grant-1');
    assert.equal(push.generation, '1');
    assert.match(dom.window.document.getElementById('bpb-profile-backup').textContent ?? '', /Backed up 1; skipped 37; failed 0/);
});

test('Pause immediately acknowledges and aborts a retractable Peakbagger read', async () => {
    let readStarted!: () => void;
    const started = new Promise<void>(resolve => { readStarted = resolve; });
    let readAborted = false;
    const sent: StubMessage[] = [];
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            const aids = [...page.window.document.querySelectorAll('a[href*="/ascent.aspx?aid="]')]
                .map(anchor => Number(new page.window.URL(anchor.href).searchParams.get('aid')));
            const existing = aids.slice(1).map(aid => `2020-01-01-peak-a${aid}`);
            prepareRuntime(page, message => {
                sent.push(message);
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                }
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') {
                    return { ok: true, enabled: true, connected: true, folders: existing };
                }
                return null;
            });
            page.window.fetch = ((_url: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
                readStarted();
                init!.signal!.addEventListener('abort', () => {
                    readAborted = true;
                    reject(new page.window.DOMException('cancelled', 'AbortError'));
                }, { once: true });
            })) as unknown as typeof fetch;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    const panel = dom.window.document.getElementById('bpb-profile-backup');
    await trustedInput(panel.querySelector('.bpb-profile-primary'), { type: 'click' });
    await started;
    const pause = [...panel.querySelectorAll('button')]
        .find(control => control.textContent === 'Pause')!;
    pause.focus();
    pause.click();

    assert.match(panel.textContent ?? '', /Pause requested.*Pausing…/s);
    assert.equal(panel.getAttribute('aria-busy'), 'true');
    assert.equal([...panel.querySelectorAll('button')]
        .find(control => control.textContent === 'Pause requested')!.disabled, true);
    assert.equal(dom.window.document.activeElement!.textContent, 'Cancel');
    await waitFor(dom, () => /Ascent and TR backup paused/.test(panel.textContent ?? ''));
    assert.equal(readAborted, true);
    assert.equal(panel.getAttribute('aria-busy'), 'false');
    assert.equal(sent.some(message => message.type === 'GITHUB_BACKUP_PROFILE_BATCH'), false);
});

test('Cancel during a GitHub write says it will stop after that batch and counts the result', async () => {
    let releaseBatch!: (value: unknown) => void;
    let batchStarted!: () => void;
    const started = new Promise<void>(resolve => { batchStarted = resolve; });
    const pending = new Promise(resolve => { releaseBatch = resolve; });
    const pushes: number[][] = [];
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            const aids = [...page.window.document.querySelectorAll('a[href*="/ascent.aspx?aid="]')]
                .map(anchor => Number(new page.window.URL(anchor.href).searchParams.get('aid')));
            const existing = aids.slice(1).map(aid => `2020-01-01-peak-a${aid}`);
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    return {
                        enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' },
                    };
                }
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') {
                    return { ok: true, enabled: true, connected: true, folders: existing };
                }
                if (message.type === 'GITHUB_BACKUP_PROFILE_BATCH') {
                    pushes.push((message.entries as { aid: number }[]).map(entry => entry.aid));
                    batchStarted();
                    return pending;
                }
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => ({
                ok: true,
                status: 200,
                url: String(url),
                headers: { get: () => null },
                text: async () => editHtml,
            })) as unknown as typeof fetch;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    const panel = dom.window.document.getElementById('bpb-profile-backup');
    await trustedInput(panel.querySelector('.bpb-profile-primary'), { type: 'click' });
    await started;
    const cancel = [...panel.querySelectorAll('button')]
        .find(control => control.textContent === 'Cancel')!;
    cancel.focus();
    cancel.click();

    assert.match(panel.textContent ?? '', /Stopping ascent and TR backup.*Stopping after the current GitHub batch…/s);
    assert.equal(panel.getAttribute('aria-busy'), 'true');
    assert.equal(panel.querySelector('button').textContent, 'Cancel requested');
    assert.equal(panel.querySelector('button').disabled, true);
    assert.equal(dom.window.document.activeElement!.classList.contains('bpb-profile-copy'), true);
    releaseBatch({ ok: true, result: { count: 1 } });
    await waitFor(dom, () => /Ascent and TR backup stopped/.test(panel.textContent ?? ''));
    assert.match(panel.textContent ?? '', /Cancelled\. Backed up 1; skipped 37; failed 0; not backed up 0/);
    assert.deepEqual(JSON.parse(JSON.stringify(pushes)), [[9100001]]);
    assert.equal(panel.getAttribute('aria-busy'), 'false');
});

test('a GPS-flagged ascent fetches its track from the current GPXFile endpoint', async () => {
    const gpxBody = '<?xml version="1.0"?><gpx version="1.1" creator="Peakbagger.com"><trk/></gpx>';
    const requested: string[] = [];
    const sent: StubMessage[] = [];
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            // Give the first ascent a GPS-track marker so loadAscent takes the
            // track branch; the list fixture otherwise carries no GPS rows.
            const firstAscent = page.window.document.querySelector('a[href*="/ascent.aspx?aid=9100001"]');
            const marker = page.window.document.createElement('img');
            marker.setAttribute('src', 'https://www.peakbagger.com/image/GPS.gif');
            marker.setAttribute('title', 'Ascent has GPS track');
            (firstAscent.closest('tr') as unknown as HTMLTableRowElement).cells[0]!.appendChild(marker);

            const aids = [...page.window.document.querySelectorAll('a[href*="/ascent.aspx?aid="]')]
                .map(anchor => Number(new page.window.URL(anchor.href).searchParams.get('aid')));
            // Everything except the GPS-flagged first ascent is already backed up.
            const existing = aids.slice(1).map(aid => `2020-01-01-peak-a${aid}`);
            prepareRuntime(page, message => {
                sent.push(message);
                if (message.type === 'GITHUB_BACKUP_STATUS') return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') return { ok: true, enabled: true, connected: true, folders: existing };
                if (message.type === 'GITHUB_BACKUP_PROFILE_BATCH') return { ok: true, result: { count: (message.entries as unknown[]).length } };
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => {
                const href = String(url);
                requested.push(href);
                const isGpx = /GPXFile\.aspx/i.test(href);
                return {
                    ok: true,
                    status: 200,
                    url: href,
                    headers: { get: (name: string) => (isGpx && /content-type/i.test(name) ? 'text/gpx; charset=utf-8' : null) },
                    text: async () => (isGpx ? gpxBody : editHtml),
                };
            }) as unknown as typeof fetch;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    await trustedInput(dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => /Ascent and TR backup complete/.test(dom.window.document.getElementById('bpb-profile-backup').textContent ?? ''));

    const gpxRequest = requested.find(href => /GPXFile\.aspx/i.test(href));
    assert.ok(gpxRequest, 'the track is fetched from the renamed endpoint');
    const gpxUrl = new URL(gpxRequest);
    assert.equal(gpxUrl.pathname, '/climber/GPXFile.aspx');
    assert.equal(gpxUrl.searchParams.get('aid'), '9100001');
    assert.equal(gpxUrl.searchParams.get('sep'), '1');
    assert.ok(!requested.some(href => /GetAscentGPX\.aspx/i.test(href)), 'the dead endpoint is never requested');

    const push = sent.find(message => message.type === 'GITHUB_BACKUP_PROFILE_BATCH') as StubMessage & {
        entries: { aid: number; gpx: string }[];
    };
    assert.ok(push);
    assert.equal(push.entries.length, 1);
    assert.equal(push.entries[0]!.aid, 9100001);
    assert.equal(push.entries[0]!.gpx, gpxBody);
    assert.match(dom.window.document.getElementById('bpb-profile-backup').textContent ?? '', /Backed up 1; skipped 37; failed 0/);
});

test('a 200 error page for the track fails with an honest, redirect-naming reason', async () => {
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            const firstAscent = page.window.document.querySelector('a[href*="/ascent.aspx?aid=9100001"]');
            const marker = page.window.document.createElement('img');
            marker.setAttribute('src', 'https://www.peakbagger.com/image/GPS.gif');
            marker.setAttribute('title', 'Ascent has GPS track');
            (firstAscent.closest('tr') as unknown as HTMLTableRowElement).cells[0]!.appendChild(marker);

            const aids = [...page.window.document.querySelectorAll('a[href*="/ascent.aspx?aid="]')]
                .map(anchor => Number(new page.window.URL(anchor.href).searchParams.get('aid')));
            const existing = aids.slice(1).map(aid => `2020-01-01-peak-a${aid}`);
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') return { enabled: true, connected: true, scope: 'original-connection', repo: { fullName: 'me/backup' } };
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') return { ok: true, enabled: true, connected: true, folders: existing };
                if (message.type === 'GITHUB_BACKUP_PROFILE_BATCH') return { ok: true, result: { count: (message.entries as unknown[]).length } };
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => {
                const href = String(url);
                // The renamed endpoint's old name 302s to a 200 HTML error page;
                // reproduce the redirected error the runner must classify.
                if (/GPXFile\.aspx/i.test(href)) {
                    return {
                        ok: true,
                        status: 200,
                        redirected: true,
                        url: 'https://www.peakbagger.com/PBError.aspx?aspxerrorpath=/climber/GPXFile.aspx',
                        headers: { get: (name: string) => (/content-type/i.test(name) ? 'text/html; charset=utf-8' : null) },
                        text: async () => '<html><head><title>Error - Peakbagger.com</title></head><body>Something went wrong.</body></html>',
                    };
                }
                return { ok: true, status: 200, url: href, headers: { get: () => null }, text: async () => editHtml };
            }) as unknown as typeof fetch;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    await trustedInput(dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    await waitFor(dom, () => /Ascent and TR backup complete/.test(dom.window.document.getElementById('bpb-profile-backup').textContent ?? ''));

    const panel = dom.window.document.getElementById('bpb-profile-backup');
    assert.match(panel.textContent ?? '', /Backed up 0; skipped 37; failed 1/);
    assert.match(panel.textContent ?? '', /Peakbagger returned an unexpected page instead of the GPS track/);
    assert.match(panel.textContent ?? '', /redirected to PBError\.aspx/);
    assert.doesNotMatch(panel.textContent ?? '', /HTTP 200/);
});

for (const changed of [true, false]) test(changed
    ? 'a changed GitHub connection stops the batch and offers a fresh repository review'
    : 'a GitHub write error pauses visibly and resume retries the same ascent', async () => {
    const pushed: number[][] = [];
    const dom = await loadPage('climber-ascents.html', {
        fixtures: PAGE_FIXTURES,
        url: PAGE_URL,
        bundles: ['content/profile-backup.js'],
        prepare: page => {
            const aids = [...page.window.document.querySelectorAll('a[href*="/ascent.aspx?aid="]')]
                .map(anchor => Number(new page.window.URL(anchor.href).searchParams.get('aid')));
            const existing = aids.slice(1).map(aid => `2020-01-01-peak-a${aid}`);
            prepareRuntime(page, message => {
                if (message.type === 'GITHUB_BACKUP_STATUS') {
                    const scope = changed && pushed.length ? 'new' : 'original';
                    return { enabled: true, connected: true, scope, repo: { fullName: `me/${scope}` } };
                }
                if (message.type === 'GITHUB_BACKUP_PROFILE_STATUS') return { ok: true, enabled: true, connected: true, folders: existing };
                if (message.type === 'GITHUB_BACKUP_PROFILE_BATCH') {
                    pushed.push(Array.from(message.entries as { aid: number }[], entry => entry.aid));
                    if (changed) return { ok: false, error: { code: 'superseded' } };
                    return pushed.length === 1
                        ? { ok: false, error: { code: 'rate-limit', message: 'API rate limit exceeded.' } }
                        : { ok: true, result: { isUpdate: false } };
                }
                return null;
            });
            page.window.fetch = (async (url: RequestInfo | URL) => ({
                ok: true,
                status: 200,
                url: String(url),
                headers: { get: () => null },
                text: async () => editHtml,
            })) as unknown as typeof fetch;
        },
    });
    await waitFor(dom, () => dom.window.document.getElementById('bpb-profile-backup'));
    await trustedInput(dom.window.document.querySelector('.bpb-profile-primary'), { type: 'click' });
    const panel = dom.window.document.getElementById('bpb-profile-backup');
    await waitFor(dom, () => /Ascent and TR backup (paused|stopped)/.test(panel.textContent ?? ''));
    if (changed) {
        assert.doesNotMatch(panel.textContent ?? '', /Resume/);
        assert.match(panel.textContent ?? '', /GitHub connection changed/);
        await trustedInput(panel.querySelector('button'), { type: 'click' });
        await waitFor(dom, () => /me\/new/.test(panel.textContent ?? ''));
        assert.deepEqual(pushed, [[9100001]]);
        return;
    }
    assert.match(panel.textContent ?? '', /GitHub request limit reached/);
    assert.match(panel.textContent ?? '', /Wait a few minutes, then try again/);
    assert.match(panel.textContent ?? '', /1-ascent batch is still ready/);
    assert.match(panel.textContent ?? '', /Resume will retry it/);
    assert.deepEqual(pushed, [[9100001]]);

    [...panel.querySelectorAll('button')].find(control => control.textContent === 'Resume')!.click();
    await waitFor(dom, () => /Ascent and TR backup complete/.test(panel.textContent ?? ''));
    assert.deepEqual(pushed, [[9100001], [9100001]]);
    assert.match(panel.textContent ?? '', /Backed up 1; skipped 37; failed 0/);
});
