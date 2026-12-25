// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ClimbListC switched its sort, year and unit controls from links to ASP.NET
// postback buttons in December 2026. The captured page predates that, so this
// rewrites it to the markup and keys read from the live page on 2026-12-24.
// Asking for year 9999 gives the all-years page: no year-only heading, seven
// more ascents, and a row for each year, of which "Unknown Year" has no colspan.

const POSTBACK_KEYS: Record<string, string> = {
    peakname: 'PeakName ', ascentdate: 'AscentDate', ascentdated: 'AscentDate desc',
    ascenttypeid: 'AscentTypeID ', gps: 'GPS desc', words: 'Words desc',
    elevft: 'SortElevFt desc', location: 'Location ', promft: 'SortPromFt desc',
    routename: 'RouteName ', vertpeakft: 'VertUpFt desc', totalkm: 'DistMi desc',
    routestring: 'RouteString ', gearstring: 'GearString ', urllink: 'UrlLink ',
};

export interface PostbackListOptions {
    sort?: string;
    year?: string;
    action?: string;
}

const OTHER_YEARS = ['Unknown Year', '2016', '2020', '2021', '2022', '2023', '2024'];
const sectionRow = (year: string) => `<tr><td${year === 'Unknown Year' ? '' : ' colspan="30"'}><b>${year}</b></td></tr>`;

const button = (id: string, call: string, label: string) =>
    `<button type="button" id="${id}" class="link-button" onclick="${call}">${label}</button>`;

export const postbackListHtml = (html: string, {
    sort = 'AscentDate', year = '2025', action = './climblistc.aspx?cid=900001',
}: PostbackListOptions = {}): string => {
    const counts = { sort: 0, year: 0, unit: 0, form: 0 };
    let page = html.replace(/<th>.*?<\/th>/gs, header => header.replace(
        /<a href="[^"]*[?;]sort=(\w+)"[^>]*>(.*?)<\/a>/gs, (_link, key: string, label: string) => {
            const value = POSTBACK_KEYS[key.toLowerCase()];
            if (!value) throw new Error(`No postback sort key for ${key}`);
            counts.sort++;
            return button('Sort', `ChangeSort('${value}'); `, label);
        }));
    page = page.replace(/<a href="[^"]*climblistc\.aspx[^"]*">(Show List using [^<]*)<\/a>/gi, (_link, label: string) => {
        counts.unit++;
        return button('UnitBtn', "ChangeUnit('m');", label);
    }).replace(/<a href="[^"]*climblistc\.aspx[^"]*[?;]y=(\d{4})[^"]*">([^<]*)<\/a>/gi, (_link, value: string, label: string) => {
        counts.year++;
        return button(value === '9999' ? 'YearBtnAll' : `YearBtn${label}`, `ChangeYear('${value}');`, label);
    });
    // Masking gave each row's Edit and date links different ids.
    let aid = '';
    page = page.replace(/(\/(ascent|AscentEdit)\.aspx\?aid=)(\d+)/g, (_all, path: string, name: string, id: string) => {
        if (name === 'ascent') aid = id;
        return path + (aid || id);
    });
    if (year === '9999') {
        // One more ascent in every other year the page offers.
        const sample = /<tr>(?:(?!<\/tr>).)*\/ascent\.aspx\?aid=(?:(?!<\/tr>).)*<\/tr>/s.exec(page)?.[0]
            // The route-gear cell nests a table. Leave it out, so the copy ends with its own row.
            .replace(/<table.*$/s, '&nbsp;</td><td>&nbsp;</td></tr>');
        if (!sample) throw new Error('The ascent-list fixture has no ascent row');
        const others = OTHER_YEARS.map((other, index) => sectionRow(other)
            + sample.replace(/([?&;]aid=)\d+/g, `$1${9200001 + index}`)).join('');
        page = page.replace(/<h2>List is for the year[^<]*<\/h2>/, '').replace(/(<h1>[^<]*) - 2025<\/h1>/, '$1</h1>')
            .replace(/(<th>.*?<\/tr>)/s, header => header + others + sectionRow('2025'));
    }
    // Ahead of the headers, so even an early click could reach ChangeSort.
    page = page.replace(/<form[^>]*>/, () => {
        counts.form++;
        return `<form name="Form1" method="post" action="${action.replaceAll('&', '&amp;')}" id="Form1">
<input type="hidden" name="__EVENTTARGET" id="__EVENTTARGET" value=""><input type="hidden" name="__EVENTARGUMENT" id="__EVENTARGUMENT" value="">
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="synthetic-viewstate"><input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="synthetic-validation">
<input type="hidden" name="HideYear" id="HideYear" value="${year}"><input type="hidden" name="HideUnit" id="HideUnit" value="ft">
<input type="hidden" name="HideSort" id="HideSort" value="${sort}">
<script>function ChangeSort(value) { document.documentElement.dataset.nativeSort = value; }
function ChangeYear(value) {
    document.getElementById('HideYear').value = value;
    document.getElementById('__EVENTTARGET').value = 'YearBtn';
    document.getElementById('Form1').submit();
}</script>`;
    });
    if (Object.values(counts).some(count => !count)) throw new Error(`The ascent-list fixture changed: ${JSON.stringify(counts)}`);
    return page;
};
