/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evalBundle, FixtureDom, loadPage, PAGE_FIXTURES, waitFor, type LoadPageOptions, type LoadedPage } from '../helpers/fixture-page.mts';

const BUNDLE = 'content/list-my-ascents.js';
const ORIGIN = 'https://www.peakbagger.com';
const load = (query: string, options: LoadPageOptions = {}) => loadPage('list-peak-list.html', {
    fixtures: PAGE_FIXTURES, bundles: [BUNDLE], url: `${ORIGIN}/list.aspx?${query}`, ...options,
});
const link = (dom: LoadedPage) => dom.window.document.querySelector<HTMLAnchorElement>('#bpb-list-my-ascents') as HTMLAnchorElement | null;

test("another climber's list links to the same view with your ascent dates", async t => {
    const dom = await load('lid=-95005&sort=ascent&cid=710001&pt=prom&hu=1&u=m#ListMap');
    t.after(() => dom.window.close());
    const mine = link(dom)!;
    assert.equal(mine.href, `${ORIGIN}/list.aspx?lid=-95005&sort=ascent&cid=900001&pt=prom&hu=1&u=m`,
        'only the climber changes, and the page opens at its top controls');
    assert.equal(mine.target, '', 'Back returns to the other climber');
    assert.equal(mine.previousElementSibling, dom.window.document.querySelector('h2'));
    assert.equal(mine.textContent, 'Show my ascent dates Your view also lets you update this list’s priority');
    for (const art of mine.querySelectorAll('svg')) assert.equal(art.getAttribute('aria-hidden'), 'true');
});

test('the winter view stays winter and says so', async t => {
    const dom = await load('lid=95005&cid=710001&w=1', { prepare: page => {
        page.window.document.querySelector('h2').innerHTML = "Showing Robin Summit's first <a href='/help/glossary.aspx#winter'>Winter</a> ascent dates for climbed peaks (8 out of 87, or 9.2%)";
    } });
    t.after(() => dom.window.close());
    assert.equal(new URL(link(dom)!.href).searchParams.get('w'), '1');
    assert.equal(link(dom)!.querySelector('strong')!.textContent, 'Show my winter ascent dates');
});

test('query names match in any case, as they do on Peakbagger', async t => {
    const dom = await load('LID=95005&CID=710001');
    t.after(() => dom.window.close());
    assert.equal(link(dom)!.href, `${ORIGIN}/list.aspx?LID=95005&CID=900001`);
});

test('your own list and ambiguous addresses get no link', async t => {
    for (const query of ['lid=95005&cid=900001', 'lid=95005', 'lid=95005&cid=0', 'lid=95005&cid=710001&cid=900001',
        'lid=95005&cid=710001&CID=710002', 'lid=95005&cid=abc', 'cid=710001', 'lid=0&cid=710001']) {
        const dom = await load(query);
        t.after(() => dom.window.close());
        assert.equal(link(dom), null, query);
    }
});

test('no link without a proven account, a recognized heading, or a reason to leave', async t => {
    const changes: Record<string, (doc: Document) => void> = {
        'signed out': doc => doc.querySelector('div')!.remove(),
        'account links disagree': doc => doc.querySelector('div a')!.setAttribute('href', '/climber/climber.aspx?cid=710009'),
        'unfamiliar heading': doc => { doc.querySelector('h2')!.textContent = 'Point Location Map'; },
        'priority controls already here': doc => doc.querySelector('h1')!.insertAdjacentHTML('beforebegin',
            '<input type="submit" id="PrioButton" value="Update Priority">'),
    };
    for (const [name, change] of Object.entries(changes)) {
        const dom = await load('lid=95005&cid=710001', { prepare: page => change(page.window.document) });
        t.after(() => dom.window.close());
        assert.equal(link(dom), null, name);
    }
});

test('the link is in place while the list is still arriving, and only once', async t => {
    const html = await readFile(new URL('../fixtures/pages/list-peak-list.html', import.meta.url), 'utf8');
    const url = `${ORIGIN}/list.aspx?lid=95005&cid=710001`;
    const dom = new FixtureDom('', { url });
    t.after(() => dom.window.close());
    const doc = dom.window.document;
    const rows = html.indexOf('<tr>');
    const heading = html.indexOf('first ascent dates');
    doc.open();
    // document.open() takes the test page's address.
    dom.window.history.replaceState(null, '', url);
    doc.write(html.slice(0, heading));
    await evalBundle(dom.window, BUNDLE);
    assert.equal(doc.readyState, 'loading');
    doc.write(html.slice(heading, rows));
    await waitFor(dom, () => doc.querySelector('#bpb-list-my-ascents'));
    assert.equal(doc.readyState, 'loading');
    assert.equal(doc.querySelectorAll('tr').length, 0);
    doc.write(html.slice(rows));
    doc.close();
    await waitFor(dom, () => doc.readyState === 'complete');
    assert.equal(doc.querySelectorAll('.bpb-list-mine').length, 1);
    assert.equal(doc.querySelector('.bpb-list-mine').nextElementSibling, doc.querySelector('table.gray'));
});
