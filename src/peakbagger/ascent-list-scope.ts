// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which years a ClimbListC page holds, and how to ask for all of them. The page
// ignores `y=` in its URL: every GET serves the current year, and choosing a
// year posts Form1 back with the hidden HideYear field. No ambient document is
// read here.

export const ALL_YEARS = '9999';
// How long a landing page waits to be replaced before it is used as it is.
export const ALL_YEARS_WAIT_MS = 5000;

const LIST_PATH = /\/climber\/climblistc\.aspx$/i;
const listForm = (doc: Document) => doc.querySelector<HTMLFormElement>('form#Form1');

// The year the server says it served, or null for the older link-based page.
export const servedListYear = (doc: Document): string | null =>
    listForm(doc)?.querySelector<HTMLInputElement>('input#HideYear')?.value ?? null;

// The address Form1 posts to, resolved against the page it came from.
export const listFormUrl = (doc: Document, pageUrl: string): URL | null => {
    const action = listForm(doc)?.getAttribute('action');
    if (!action) return null;
    try {
        const url = new URL(action, pageUrl);
        return url.origin === new URL(pageUrl).origin && LIST_PATH.test(url.pathname) ? url : null;
    } catch { return null; }
};

export const allYearsPostBody = (doc: Document): string | null => {
    const form = listForm(doc);
    if (!form || servedListYear(doc) === null) return null;
    const body = new URLSearchParams();
    for (const field of form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name]')) body.set(field.name, field.value);
    if (!body.get('__VIEWSTATE') || !body.get('__EVENTVALIDATION')) return null;
    body.set('__EVENTTARGET', 'YearBtn');
    body.set('__EVENTARGUMENT', '');
    body.set('HideYear', ALL_YEARS);
    // Only a list in date order has the year rows that prove its scope.
    body.set('HideSort', 'AscentDate');
    return body.toString();
};

// The years a postback page offers, as its year rows would spell them.
export const offeredListYears = (doc: Document): string[] =>
    [...doc.querySelectorAll('button[id^="YearBtn"]')]
        .map(button => /ChangeYear\('(\d{4})'\)/.exec(button.getAttribute('onclick') || '')?.[1])
        .filter((year): year is string => Boolean(year) && year !== ALL_YEARS)
        .map(year => year === '0000' ? 'Unknown' : year);

// A link that asks for every year still lands on one. Returns the page's own
// All button when this page is such a landing.
export const pendingAllYearsButton = (doc: Document, pageUrl: string): HTMLButtonElement | null => {
    const url = new URL(pageUrl);
    if (!LIST_PATH.test(url.pathname) || url.searchParams.get('y') !== ALL_YEARS) return null;
    const year = servedListYear(doc);
    if (year === null || year === ALL_YEARS || !listFormUrl(doc, pageUrl)) return null;
    return listForm(doc)!.querySelector<HTMLButtonElement>('button#YearBtnAll');
};

export const openingAllYears = (doc: Document, pageUrl: string): boolean =>
    listForm(doc)?.dataset.bpbOpeningAllYears === 'true' || pendingAllYearsButton(doc, pageUrl) !== null;

// Drop the year request from the address first. The posted page then no longer
// asks for anything, so it cannot repeat this or override a year chosen later.
export const openAllYears = (doc: Document, pageUrl: string): boolean => {
    const button = pendingAllYearsButton(doc, pageUrl);
    const target = button && listFormUrl(doc, pageUrl);
    if (!button || !target) return false;
    target.searchParams.delete('y');
    target.searchParams.delete('j');
    const form = listForm(doc)!;
    form.setAttribute('action', target.href);
    // The click changes HideYear at once, so the field no longer tells another
    // content script that this page is on its way out. This mark does.
    form.dataset.bpbOpeningAllYears = 'true';
    button.click();
    return true;
};
