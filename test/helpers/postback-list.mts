// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ClimbListC switched its sortable headers from links to ASP.NET postback
// buttons in December 2026. The captured page predates that, so this rewrites
// its headers to the markup and keys read from the live page on 2026-12-24.

const POSTBACK_KEYS: Record<string, string> = {
    peakname: 'PeakName ', ascentdate: 'AscentDate', ascentdated: 'AscentDate desc',
    ascenttypeid: 'AscentTypeID ', gps: 'GPS desc', words: 'Words desc',
    elevft: 'SortElevFt desc', location: 'Location ', promft: 'SortPromFt desc',
    routename: 'RouteName ', vertpeakft: 'VertUpFt desc', totalkm: 'DistMi desc',
    routestring: 'RouteString ', gearstring: 'GearString ', urllink: 'UrlLink ',
};

export const postbackListHtml = (html: string, servedSort = 'AscentDate'): string => {
    let converted = 0;
    const page = html.replace(/<th>.*?<\/th>/gs, header => header.replace(
        /<a href="[^"]*[?;]sort=(\w+)"[^>]*>(.*?)<\/a>/gs, (_link, key: string, label: string) => {
            const value = POSTBACK_KEYS[key.toLowerCase()];
            if (!value) throw new Error(`No postback sort key for ${key}`);
            converted++;
            return `<button type="button" class="link-button" onclick="ChangeSort('${value}'); ">${label}</button>`;
        }));
    if (!converted) throw new Error('The ascent-list fixture has no sort links to convert.');
    if (!/<form[^>]*>/.test(page)) throw new Error('The ascent-list fixture has no form to post back.');
    // Ahead of the headers, so even an early click could reach ChangeSort.
    return page.replace(/<form[^>]*>/, form => `${form}<input type="hidden" name="HideSort" id="HideSort" value="${servedSort}">
<script>function ChangeSort(value) { document.documentElement.dataset.nativeSort = value; }</script>`);
};
