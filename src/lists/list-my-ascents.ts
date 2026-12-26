// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — on a peak list showing another climber's ascent dates,
// links to the same list with the signed-in climber's. Peakbagger shows its
// List Priority and quick-add controls only on that version of the page.

import { peakbaggerAccount } from '../peakbagger/peakbagger-account.ts';

const LINK_ID = 'bpb-list-my-ascents';
const HEADING = /^Showing\b.*\bascent dates\b/i;

// ASP.NET reads query names without regard to case. forEach, not an iterator:
// see queryKeys in peakbagger-account.ts.
const valuesOf = (url: URL, name: string): string[] => {
    const values: string[] = [];
    url.searchParams.forEach((value, key) => { if (key.toLowerCase() === name) values.push(value); });
    return values;
};

// The same list, sort, units and winter view for `ownCid`, or null when the
// page already shows that climber. Peakbagger treats a missing or zero cid as
// the signed-in climber.
const myAscentsUrl = (pageUrl: string, ownCid: string): string | null => {
    const url = new URL(pageUrl);
    const lists = valuesOf(url, 'lid');
    const climbers = valuesOf(url, 'cid');
    if (lists.length !== 1 || !/^-?[1-9]\d*$/.test(lists[0])
        || climbers.length !== 1 || !/^[1-9]\d*$/.test(climbers[0]) || climbers[0] === ownCid) return null;
    const names: string[] = [];
    url.searchParams.forEach((_value, key) => { if (key.toLowerCase() === 'cid') names.push(key); });
    url.searchParams.set(names[0], ownCid);
    // The priority controls are at the top of the page, not at an anchor.
    url.hash = '';
    return url.href;
};

const SVG = 'http://www.w3.org/2000/svg';

const drawing = (doc: Document, name: string, viewBox: string, shapes: [string, Record<string, string>][]): SVGSVGElement => {
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('class', name);
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('aria-hidden', 'true');
    for (const [tag, attributes] of shapes) {
        const shape = doc.createElementNS(SVG, tag);
        for (const [attribute, value] of Object.entries(attributes)) shape.setAttribute(attribute, value);
        svg.append(shape);
    }
    return svg;
};

// A sketch of the page the link opens. Only the priority menu and its Update
// button, in the page's top-left corner, carry the accent colour.
const illustration = (doc: Document): SVGSVGElement => drawing(doc, 'bpb-list-mine-art', '0 0 72 44', [
    ['rect', { class: 'page', x: '.5', y: '.5', width: '71', height: '43', rx: '4' }],
    ['rect', { class: 'menu', x: '6', y: '6', width: '28', height: '14', rx: '3' }],
    ['path', { class: 'mark', d: 'M23.5 11.6l2.8 2.8 2.8-2.8' }],
    ['rect', { class: 'update', x: '38', y: '7', width: '19', height: '12', rx: '3' }],
    ['path', { class: 'faint', d: 'M7 27h30M7 32h24M7 37h27M47 27h17M47 32h17M47 37h17' }],
]);

const chevron = (doc: Document): SVGSVGElement => drawing(doc, 'bpb-list-mine-go', '0 0 8 14', [
    ['path', { class: 'mark', d: 'M1.5 2l5 5-5 5' }],
]);

const buildLink = (doc: Document, href: string): HTMLAnchorElement => {
    const link = doc.createElement('a');
    link.id = LINK_ID;
    link.className = 'bpb-list-mine';
    link.href = href;
    const copy = doc.createElement('span');
    copy.className = 'bpb-list-mine-copy';
    const title = doc.createElement('strong');
    // The link keeps the winter view, so its label must not promise every date.
    const winter = valuesOf(new URL(href), 'w').join() === '1';
    title.textContent = `Show my ${winter ? 'winter ' : ''}ascent dates`;
    const note = doc.createElement('span');
    note.textContent = 'Your view also lets you update this list’s priority';
    copy.append(title, ' ', note);
    link.append(illustration(doc), copy, chevron(doc));
    return link;
};

const listHeading = (doc: Document): HTMLHeadingElement | null =>
    [...doc.querySelectorAll('h2')].find(heading =>
        HEADING.test((heading.textContent ?? '').replace(/\s+/g, ' ').trim())) ?? null;

(() => {
    // The account bar and any priority controls come before this heading, so
    // it alone decides. Mount as soon as it is parsed: waiting for
    // the whole list would push rows down after they were painted.
    const settle = (): boolean => {
        const heading = listHeading(document);
        if (!heading) return false;
        const { cid } = peakbaggerAccount.fromDocument(document);
        const href = cid && !document.getElementById(LINK_ID) && !document.getElementById('PrioButton')
            ? myAscentsUrl(location.href, cid) : null;
        if (href) heading.after(buildLink(document, href));
        return true;
    };
    if (settle() || document.readyState !== 'loading') return;
    const observer = new MutationObserver(() => { if (settle()) observer.disconnect(); });
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', () => { observer.disconnect(); settle(); }, { once: true });
})();
