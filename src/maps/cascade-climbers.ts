// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// CascadeClimbers' Mountain Wiki addresses a peak by its slugified name and
// publishes no Peakbagger ID. Names repeat (Washington alone has several Red
// Mountains), so a slug built from a name can open the wrong mountain or a
// missing page. Link straight to a page only for a pair someone has checked;
// every other peak in the site's home region gets a search for its name.

const ORIGIN = 'https://cascadeclimbers.com';

// Peakbagger ID → wiki slug. Add a pair only after matching the page's name,
// elevation and state to the Peakbagger peak. Never generate these from names,
// and do not crawl the site for them: its owner blocks automated collection.
export const CASCADE_CLIMBERS_PAGES: ReadonlyMap<number, string> = new Map([
    [2296, 'mount-rainier'],
    [2318, 'lane-peak'],
]);

const REGIONS = new Set(['washington', 'oregon', 'british columbia']);

const clean = (text: string | null | undefined) => (text || '').replace(/\s+/g, ' ').trim();

export interface CascadeClimbersLink {
    label: string;
    detail: string;
    href: string;
}

// Border peaks list one state or province per line, and a state's highest
// peak carries a "(Highest Point)" note.
export function readPeakRegions(peakTable: HTMLTableElement): string[] {
    const rows = [...peakTable.querySelectorAll('tr')].filter(row =>
        row.closest('table') === peakTable && row.cells.length === 2
        && clean(row.cells[0].textContent).toLowerCase() === 'state/province');
    if (rows.length !== 1) return [];
    const cell = rows[0].cells[1].cloneNode(true) as HTMLTableCellElement;
    for (const br of cell.querySelectorAll('br')) br.replaceWith('\n');
    return (cell.textContent || '').split('\n')
        .map(line => clean(line.replace(/\([^)]*\)/g, '')).toLowerCase()).filter(Boolean);
}

// The page's only h1 is "Name, Region". Peakbagger names a subpeak
// "Parent - Subpeak", a form nobody writes in a trip report, and the second
// half alone can be just "East Peak", so search for the parent.
export function readPeakSearchName(doc: Document): string {
    const headings = doc.querySelectorAll('h1');
    return headings.length === 1 ? clean(clean(headings[0].textContent).replace(/,[^,]*$/, '').split(' - ')[0]) : '';
}

export function resolveCascadeClimbersLink({ peakId, name, regions }: {
    peakId: number | null;
    name: string;
    regions: readonly string[];
}): CascadeClimbersLink | null {
    const slug = peakId === null ? undefined : CASCADE_CLIMBERS_PAGES.get(peakId);
    if (slug) {
        return {
            label: 'CascadeClimbers peak page',
            detail: 'Routes, conditions and trip reports',
            href: `${ORIGIN}/forum/fawiki/mountain/${slug}/`,
        };
    }
    const phrase = clean(name.replaceAll('"', ' '));
    if (!phrase || !regions.some(region => REGIONS.has(region))) return null;
    // The site's own search box address. The forum's /forum/search/ page finds
    // nothing for a quoted name passed in its URL.
    return {
        label: 'CascadeClimbers search',
        detail: `Results for ${phrase}`,
        href: `${ORIGIN}/forum/app/?${new URLSearchParams({ do: 'search', q: phrase })}`,
    };
}
