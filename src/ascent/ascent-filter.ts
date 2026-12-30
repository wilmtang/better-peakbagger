// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — ascent-list filter and instant table-sort content script.
// Runs in the default isolated content-script world: it only reads list-table
// DOM and reorders existing rows. Chip toggles stay in page localStorage;
// filter order is shared through extension settings. No page-global access is
// needed. Buddy
// and peak-list pages reuse only the sorter; they have no beta filter surface.

import { insetSelectArrow } from '../ui/select-arrow.ts';
import { settings as S } from '../settings/settings.ts';
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { favoriteClimbers as F } from '../favorites/favorite-climbers.ts';
import * as I from '../favorites/ignored-climbers.ts';
import { observeIgnored } from '../favorites/ignored-client.ts';
import { createFavoriteSource } from '../favorites/favorite-source.ts';
import { reportStyle, utilityButton, paintReveal, accountRecovery } from '../favorites/report-controls.ts';
import { authorInCell } from '../favorites/report-adapters.ts';
import { numericParam, ownerClimberId } from '../profile/profile-backup-core.ts';
import { ALL_YEARS_WAIT_MS, openAllYears } from '../peakbagger/ascent-list-scope.ts';
import { dom } from '../ui/dom.ts';
import { createLayoutMenu } from '../ui/layout-menu.ts';
import { trustedAction as TrustedAction } from '../ui/trusted-action.ts';
import { beginBuddyCacheRead, publishBuddyCache } from '../favorites/buddy-cache.ts';

type ChipKey = 'beta' | 'tr' | 'gps' | 'link' | 'fav';
type BetaFilterKey = ChipKey | 'month';
type SortDirection = 'asc' | 'desc';
type SortValue = number | string | (number | string)[];

type NativeSortControl = HTMLAnchorElement | HTMLButtonElement;

interface SortTarget {
    control: NativeSortControl;
    columnIndex: number;
    key: string;
    dir: SortDirection | null;
}

interface SortableColumn {
    id: string;
    index: number;
    key: string;
    label: string;
    defaultDir: SortDirection;
    cell: HTMLTableCellElement;
    control: HTMLButtonElement | null;
    arrow: HTMLSpanElement | null;
}

interface AscentRecord {
    row: HTMLTableRowElement;
    climberId: number | null;
    originalDisplay: string;
    month: number;
    words: number;
    gps: boolean;
    link: boolean;
    beta: boolean;
    fav?: boolean;
    visible: boolean;
    sortIndex?: number;
    sortValues?: Map<string, SortValue>;
}

interface AscentSection {
    row: HTMLTableRowElement;
    items: AscentRecord[];
    visible: boolean;
}

interface FilterState {
    beta: boolean;
    tr: boolean;
    minWords: number;
    gps: boolean;
    link: boolean;
    fav: boolean;
    month: string;
    peakOrder: BetaFilterKey[];
    personalOrder: BetaFilterKey[];
}

interface IgnoredState {
    list: { entries: { cid: number }[] } | null;
    error: string;
}

interface FavoriteSourceState {
    ids?: Set<number>;
    mode?: 'buddies' | 'custom';
    error?: string;
    available?: boolean;
    loading?: boolean;
    accountRequired?: boolean;
}

interface PointerDragState {
    pointerId: number;
    key: BetaFilterKey;
    item: HTMLSpanElement;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startOffsetLeft: number;
    startOffsetTop: number;
    translateX: number;
    translateY: number;
    startOrder: BetaFilterKey[];
    dragging: boolean;
    handle: HTMLButtonElement;
    surface: HTMLElement;
}

const pageParams = new URLSearchParams(location.search);
const pagePathname = location.pathname.toLowerCase();
const isAscentListPage = /\/climber\/(?:peakascents|climblistc)\.aspx$/.test(pagePathname);
const isPeakAscentsPage = pagePathname.endsWith('/climber/peakascents.aspx');
const isBuddyListPage = pagePathname.endsWith('/report/report.aspx')
        && (pageParams.get('r') || '').toLowerCase() === 'b';
const isPeakListPage = pagePathname.endsWith('/list.aspx');
const isSorterOnlyPage = isBuddyListPage || isPeakListPage;

// This script runs at document_start; kick off the one settings read now, at
// module load, so both the newest-first auto-sort and the "has beta"
// definition reuse it instead of adding a storage round-trip to the critical
// path. Sorter-only pages do not need ascent settings. Resolves to the
// cleaned settings, or null on any read failure.
const settingsPromise: Promise<Record<string, unknown> | null> = isAscentListPage
    ? S.requireCurrent().catch(() => null)
    : Promise.resolve(null);
let ignoredState: IgnoredState = { list: null, error: '' };
let favoriteSourceState: FavoriteSourceState | null = null;
let updateIgnored = () => {};
let updateFavoriteSource = () => {};
const ignoredReader = isPeakAscentsPage ? observeIgnored(chrome, (state: IgnoredState) => {
    ignoredState = state; updateIgnored();
}) : null;
let favoriteSettings = settingsPromise;
const makeFavoriteSource = createFavoriteSource as (options: {
    api: typeof chrome;
    doc: Document;
    settings: {
        requireCurrent: () => Promise<Record<string, unknown> | null>;
        subscribe: (listener: (config: Record<string, unknown>) => void) => unknown;
    };
    onState: (state: FavoriteSourceState) => void;
}) => {
    ready: Promise<unknown>;
    reconcile: () => void;
    refresh: (options?: { force?: boolean; active?: boolean }) => Promise<unknown>;
    retry: () => Promise<unknown>;
    resume: () => Promise<unknown>;
    pause: () => void;
};
const favoriteSource = isPeakAscentsPage ? makeFavoriteSource({ api: chrome, doc: document,
    settings: { requireCurrent: () => favoriteSettings, subscribe: (listener: (config: Record<string, unknown>) => void) => S.subscribe((config: Record<string, unknown>) => {
        favoriteSettings = Promise.resolve(config); listener(config);
    }) },
    onState: (state: FavoriteSourceState) => { favoriteSourceState = state; updateFavoriteSource(); } }) : null;

// Chip toggles, month and the word threshold remain page-local. Order is synced;
// existing page-local orders seed the settings on the first list visit.

const STORAGE_KEY = 'pbAscentBetaFilter.v1';
const MONTH_RANGES = [
    { value: 'dec-feb', label: 'Dec–Feb', months: [12, 1, 2] },
    { value: 'mar-may', label: 'Mar–May', months: [3, 4, 5] },
    { value: 'jun-aug', label: 'Jun–Aug', months: [6, 7, 8] },
    { value: 'sep-nov', label: 'Sep–Nov', months: [9, 10, 11] },
];
const MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
].map((label, index) => ({ value: String(index + 1), label, months: [index + 1] }));
const MONTH_CHOICES = [...MONTH_RANGES, ...MONTHS];
const monthChoice = (value: unknown) => MONTH_CHOICES.find(choice => choice.value === value);
const PEAK_FILTER_ORDER = Schema.PEAK_FILTER_ORDER as readonly BetaFilterKey[];
const PERSONAL_FILTER_ORDER = Schema.PERSONAL_FILTER_ORDER as readonly BetaFilterKey[];
const defaultState = (): FilterState => ({
    beta: false,
    tr: false,
    minWords: 1,
    gps: false,
    link: false,
    fav: false,
    month: '',
    peakOrder: [...PEAK_FILTER_ORDER],
    personalOrder: [...PERSONAL_FILTER_ORDER],
});

const cleanOrder = (value: unknown, expected: readonly BetaFilterKey[]): BetaFilterKey[] => {
    if (!Array.isArray(value)) return [...expected];
    // Older local orders contain every chip but predate the movable month control.
    const order = value.includes('month') ? value : [...value, 'month'];
    return order.length === expected.length && new Set(order).size === expected.length
        && order.every((key): key is BetaFilterKey => typeof key === 'string' && (expected as readonly string[]).includes(key))
        ? [...order] : [...expected];
};

const cleanState = (saved: unknown): FilterState => {
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return defaultState();
    const record = saved as Record<string, unknown>;
    const state = defaultState();
    for (const key of ['beta', 'tr', 'gps', 'link', 'fav'] as const) {
        if (typeof record[key] === 'boolean') state[key] = record[key];
    }
    if (typeof record.minWords === 'number' && Number.isSafeInteger(record.minWords) && record.minWords > 0) {
        state.minWords = record.minWords;
    }
    state.month = monthChoice(record.month)?.value ?? '';
    state.peakOrder = cleanOrder(record.peakOrder, PEAK_FILTER_ORDER);
    state.personalOrder = cleanOrder(record.personalOrder, PERSONAL_FILTER_ORDER);
    return state;
};

const loadState = (): FilterState => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const saved: unknown = raw ? JSON.parse(raw) : null;
        return cleanState(saved);
    } catch { /* corrupted state -> defaults */ }
    return defaultState();
};

const saveState = (state: FilterState) => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
};

// Cells that "look empty" may contain a literal &nbsp; depending on column.
const normalize = (text: string | null | undefined) => (text || '').replace(/\u00a0/g, ' ').trim();
const canonicalSortKey = (key: string | null | undefined) => {
    const lower = (key || '').toLowerCase();
    return ({
        ascent: 'ascentdate',
        ascentdated: 'ascentdate',
        elev: 'elevft',
        prom: 'promft',
        // ClimbListC's postback keys. They keep these names in metric view too.
        sortelevft: 'elevft',
        sortpromft: 'promft',
        vertupft: 'vertpeakft',
        distmi: 'totalkm',
        tripmi: 'tripkm'
    } as Record<string, string | undefined>)[lower] || lower;
};

// Peakbagger serves two kinds of sortable header. Most lists use links carrying
// a `sort=` parameter. ClimbListC instead posts Form1 back from
// `<button onclick="ChangeSort('AscentDate desc');">`, records the served sort
// in the hidden HideSort field, and ignores `sort=` in the page URL. Both are
// read into the link vocabulary, where descending dates are `ascentdated`.
const NATIVE_SORT_CONTROLS = 'a[href], button[onclick]';
const postbackSortKey = (value: string) => {
    const [key = '', direction = ''] = value.trim().split(/\s+/);
    return /^ascentdate$/i.test(key) && /^desc$/i.test(direction) ? 'ascentdated' : key;
};
const nativeSortKey = (control: NativeSortControl): string => {
    if (control.tagName === 'BUTTON') {
        const call = /^\s*ChangeSort\(\s*'([^']*)'\s*\)/.exec(control.getAttribute('onclick') || '');
        return call ? postbackSortKey(call[1]) : '';
    }
    try { return new URL((control as HTMLAnchorElement).href, location.href).searchParams.get('sort') || ''; }
    catch { return ''; }
};
const urlSortKey = () => (new URLSearchParams(location.search).get('sort') || '').toLowerCase();
const postbackSortField = () => document.querySelector<HTMLInputElement>('input#HideSort');
const servedSortKey = () => {
    const field = postbackSortField();
    return field ? postbackSortKey(field.value).toLowerCase() : urlSortKey();
};

// --- Early table-sort click guard -----------------------------------------
// The client-side sorter (below) only wires up once the DOM is parsed. On a
// large ascent list the header is clickable well before then, so hold native
// sort-link clicks until the sorter has decided whether it owns this table.
// Links outside table headers (year jumps, unit toggles, etc.) are untouched.
const tableSortTarget = (target: EventTarget | null): SortTarget | null => {
    if (!isAscentListPage && !isSorterOnlyPage) return null;
    const element = target instanceof Element ? target : null;
    const control = element?.closest<NativeSortControl>(NATIVE_SORT_CONTROLS) ?? null;
    if (!control) return null;
    const header = control.closest<HTMLTableCellElement>('th');
    if (!header) return null;
    const rawKey = nativeSortKey(control);
    const isBuddyHeader = isBuddyListPage && !!header.closest('#RGridView');
    if (!rawKey && !isBuddyHeader) return null;
    const lowerKey = rawKey.toLowerCase();
    const fallbackKey = normalize(header.textContent).toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!lowerKey && !fallbackKey) return null;
    return {
        control,
        columnIndex: header.cellIndex,
        key: canonicalSortKey(lowerKey || fallbackKey),
        dir: lowerKey === 'ascentdated' ? 'desc'
            : (lowerKey === 'ascentdate' || lowerKey === 'ascent' ? 'asc' : null)
    };
};

let sortReady = false;       // instant sorter is wired and owns these clicks
let sortOptOut = false;      // page isn't a candidate: let clicks navigate
let pendingSortTarget: SortTarget | null = null; // a click held before the sorter decided
let applyInstantSort: ((target: { columnIndex: number; key: string; dir: SortDirection | null }) => void) | null = null;
let userSorted = false;      // a header sort the user chose must beat the auto-flip

// A modified click belongs to the browser. Until the sorter replaces them,
// these headers are still real anchors carrying Peakbagger's own `sort=` URL,
// so ctrl/cmd/shift-click is an ordinary "open the sorted list over there"
// gesture — and this guard runs at document_start precisely during the window
// when they are still anchors. Swallowing it opened nothing, then either sorted
// this page in place or navigated it through optOutInstantSort(). It is also
// not evidence of a chosen sort: whatever the other tab shows, this page's
// order is still the one Peakbagger served, so `userSorted` must stay false and
// the newest-first flip must still apply here. src/ui/section-nav.ts holds the
// same bar for the settings sidebar.
const isModifiedClick = (event: MouseEvent) => event.defaultPrevented || event.button !== 0
    || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

document.addEventListener('click', event => {
    if (isModifiedClick(event)) return;
    const target = tableSortTarget(event.target);
    if (!target || sortOptOut) return; // not ours, or navigation is allowed
    // Record the intent as soon as the click is captured — this fires for
    // clicks held before the sorter is wired AND for the later replay, so
    // the newest-first auto-flip never fights a sort the user picked.
    userSorted = true;
    event.preventDefault();
    // A postback button sorts from its own onclick, which preventDefault does
    // not stop. Keep the event from reaching it.
    if (target.control.tagName === 'BUTTON') event.stopPropagation();
    if (sortReady && applyInstantSort) applyInstantSort(target);
    else pendingSortTarget = target;   // hold until the sorter decides
}, true);

// Called on any path that will NOT run the instant sorter, so a held click
// isn't swallowed forever: fulfill it as a normal navigation or postback and
// stop intercepting.
const optOutInstantSort = () => {
    if (sortOptOut || sortReady) return;
    sortOptOut = true;
    if (pendingSortTarget) {
        const { control } = pendingSortTarget;
        pendingSortTarget = null;
        if (control.tagName === 'BUTTON') control.click();
        else try { location.href = (control as HTMLAnchorElement).href; } catch { /* sandboxed */ }
    }
};

// --- Instant table sorting ------------------------------------------------
// Replace sortable headers with buttons that reorder only the rows already on
// the page. Sorter-only tables also gain a control for unlinked fields such as
// Rank. Date-sorted ascent pages keep Peakbagger's exact served order so
// Unknown, partial, and malformed dates retain backend semantics. Other
// columns use values already present in their cells; their sort is stable and
// type-aware for numbers, presence flags, icons, and dates.
const setupInstantTableSort = ({
    headerRow, sections, preamble, rows, dataRows,
    sortEveryHeader = false, inferActiveSort = false, preserveUrl = false,
    defaultSortKey = 'ascentdate'
}: {
    headerRow: HTMLTableRowElement;
    sections: AscentSection[];
    preamble: AscentRecord[];
    rows: HTMLTableRowElement[];
    dataRows: AscentRecord[];
    sortEveryHeader?: boolean;
    inferActiveSort?: boolean;
    preserveUrl?: boolean;
    defaultSortKey?: string;
}) => {
    const numericKeys = new Set([
        'words', 'vertpeakft', 'tripupft', 'totalkm', 'tripkm',
        'quality', 'elevft', 'promft', 'ascents', 'rank'
    ]);
    const descendingFirstKeys = new Set([
        ...Array.from(numericKeys).filter(key => key !== 'rank'),
        'gps', 'routestring', 'gearstring', 'urllink'
    ]);
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

    const sortable: SortableColumn[] = Array.from(headerRow.cells).flatMap((cell, index) => {
        const controls = Array.from(cell.querySelectorAll<NativeSortControl>(NATIVE_SORT_CONTROLS));
        const primary = controls.find(control => nativeSortKey(control).toLowerCase() !== 'ascentdated');
        const rawKey = primary ? nativeSortKey(primary) : '';
        if (!rawKey && !sortEveryHeader) return [];
        const label = normalize(primary && primary.textContent) || normalize(cell.textContent);
        const key = canonicalSortKey(rawKey
                || label.toLowerCase().replace(/[^a-z0-9]+/g, ''));
        if (!key || !label) return [];
        return [{
            id: `${index}:${key}`,
            index,
            key,
            label,
            defaultDir: descendingFirstKeys.has(key) ? 'desc' : 'asc',
            cell,
            control: null,
            arrow: null
        }];
    });
    if (!sortable.length) {
        optOutInstantSort();
        return false;
    }

    dataRows.forEach((record, index) => {
        record.sortIndex = index;
        record.sortValues = new Map();
    });
    const readValueAt = (record: AscentRecord, column: SortableColumn): SortValue => {
        const cell = record.row.cells[column.index];
        if (!cell) return '';

        if (column.key === 'ascentdate') {
            const text = normalize(cell.textContent);
            const match = /(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?/.exec(text);
            if (!match) return [0, 0, 0, text.toLowerCase()];
            return [
                parseInt(match[1], 10),
                match[2] ? parseInt(match[2], 10) : 0,
                match[3] ? parseInt(match[3], 10) : 0,
                text.slice(match.index + match[0].length).replace(/[()]/g, '').trim().toLowerCase()
            ];
        }
        if (column.key === 'words') return record.words;
        if (column.key === 'gps') return record.gps ? 1 : 0;
        if (column.key === 'urllink') return cell.querySelector('a[href]') ? 1 : 0;
        if (numericKeys.has(column.key)) {
            const match = /-?\d+(?:\.\d+)?/.exec(normalize(cell.textContent).replace(/,/g, ''));
            return match ? parseFloat(match[0]) : 0;
        }
        if (column.key === 'routestring' || column.key === 'gearstring') {
            return Array.from(cell.querySelectorAll('img')).map(image => {
                const src = image.getAttribute('src') || '';
                return src.slice(src.lastIndexOf('/') + 1);
            }).join('|');
        }

        const text = normalize(cell.textContent);
        if (text) return text;
        return Array.from(cell.querySelectorAll('img')).map(image =>
            normalize(image.title || image.alt || image.getAttribute('src'))
        ).join('|');
    };
    const valueAt = (record: AscentRecord, column: SortableColumn): SortValue => {
        const map = record.sortValues!;
        if (!map.has(column.id)) {
            map.set(column.id, readValueAt(record, column));
        }
        return map.get(column.id)!;
    };
    const compareValues = (left: SortValue, right: SortValue): number => {
        if (Array.isArray(left) && Array.isArray(right)) {
            for (let i = 0; i < Math.max(left.length, right.length); i++) {
                const compared = compareValues(left[i] ?? '', right[i] ?? '');
                if (compared) return compared;
            }
            return 0;
        }
        if (typeof left === 'number' && typeof right === 'number') return left - right;
        return collator.compare(String(left), String(right));
    };
    const compareRecords = (left: AscentRecord, right: AscentRecord, column: SortableColumn, dir: SortDirection, stable = true) => {
        const compared = compareValues(valueAt(left, column), valueAt(right, column));
        if (compared) return dir === 'asc' ? compared : -compared;
        return stable ? (left.sortIndex ?? 0) - (right.sortIndex ?? 0) : 0;
    };
    const inferDirection = (column: SortableColumn): SortDirection | null => {
        let ascending = true;
        let descending = true;
        let varied = false;
        for (let i = 1; i < dataRows.length && (ascending || descending); i++) {
            const compared = compareRecords(dataRows[i - 1], dataRows[i], column, 'asc', false);
            if (compared) varied = true;
            if (compared > 0) ascending = false;
            if (compared < 0) descending = false;
        }
        if (varied && ascending) return 'asc';
        if (varied && descending) return 'desc';
        return null;
    };

    const requestedSortRaw = servedSortKey();
    const requestedSort = canonicalSortKey(requestedSortRaw);
    const urlSort = requestedSort || (inferActiveSort ? '' : defaultSortKey);
    const dateServed = !preserveUrl && urlSort === 'ascentdate';
    const years = sections
        .map(section => parseInt(normalize(section.row.textContent), 10))
        .filter(Number.isFinite);
    const servedDateDir: SortDirection = years.length > 1
        ? (years[0] > years[years.length - 1] ? 'desc' : 'asc')
        : (requestedSortRaw === 'ascentdated' ? 'desc' : 'asc');
    const servedOrder = rows.slice(rows.indexOf(headerRow) + 1);
    const reversedDateOrder: HTMLTableRowElement[] = [];
    for (let i = sections.length - 1; i >= 0; i--) {
        reversedDateOrder.push(sections[i].row);
        for (let j = sections[i].items.length - 1; j >= 0; j--) {
            reversedDateOrder.push(sections[i].items[j].row);
        }
    }
    for (let i = preamble.length - 1; i >= 0; i--) reversedDateOrder.push(preamble[i].row);
    const knownRows = new Set([
        ...dataRows.map(record => record.row),
        ...sections.map(section => section.row)
    ]);
    const otherRows = servedOrder.filter(row => !knownRows.has(row));
    reversedDateOrder.push(...otherRows);

    const appendRecords = (records: AscentRecord[], showSections: boolean) => {
        const fragment = document.createDocumentFragment();
        for (const section of sections) section.row.hidden = !showSections;
        for (const record of records) fragment.appendChild(record.row);
        for (const row of otherRows) fragment.appendChild(row);
        for (const section of sections) fragment.appendChild(section.row);
        headerRow.parentNode?.appendChild(fragment);
    };

    let currentColumn: SortableColumn | null = null;
    let currentDir: SortDirection | null = null;
    if (inferActiveSort) {
        // GridView pages do not expose their active sort in the URL. Mark a
        // column active only when its displayed values prove a direction;
        // all-equal action columns are not evidence of a served sort.
        for (const column of sortable) {
            const direction = inferDirection(column);
            if (!direction) continue;
            currentColumn = column;
            currentDir = direction;
            break;
        }
    } else if (dateServed) {
        currentColumn = sortable.find(column => column.key === 'ascentdate') || null;
        currentDir = currentColumn ? servedDateDir : null;
    } else {
        const servedColumn = sortable.find(column => column.key === urlSort) || null;
        const servedDirection = servedColumn && inferDirection(servedColumn);
        if (servedDirection) {
            currentColumn = servedColumn;
            currentDir = servedDirection;
        }
    }

    const directionWords = (column: SortableColumn, dir: SortDirection) => {
        if (column.key === 'ascentdate') return dir === 'asc' ? 'oldest first' : 'newest first';
        return dir === 'asc' ? 'ascending' : 'descending';
    };
    const paint = () => {
        for (const column of sortable) {
            const active = currentColumn && currentColumn.id === column.id;
            column.cell.removeAttribute('aria-sort');
            column.arrow!.textContent = active ? (currentDir === 'asc' ? ' ▲' : ' ▼') : '';
            if (active && currentDir) {
                const current = directionWords(column, currentDir);
                const nextDir: SortDirection = currentDir === 'asc' ? 'desc' : 'asc';
                const next = directionWords(column, nextDir);
                column.cell.setAttribute('aria-sort', currentDir === 'asc' ? 'ascending' : 'descending');
                column.control!.title = `Sorted ${current}. Click to sort ${next}.`;
                column.control!.setAttribute('aria-label', `${column.label}, sorted ${current}. Sort ${next}.`);
            } else {
                const first = directionWords(column, column.defaultDir);
                column.control!.title = `Sort ${first}.`;
                column.control!.setAttribute('aria-label', `${column.label}. Sort ${first}.`);
            }
        }
    };

    const apply = (column: SortableColumn | undefined, dir: SortDirection) => {
        if (!column || (currentColumn && currentColumn.id === column.id && currentDir === dir)) return;

        if (column.key === 'ascentdate' && dateServed) {
            for (const section of sections) section.row.hidden = false;
            const order = dir === servedDateDir ? servedOrder : reversedDateOrder;
            const fragment = document.createDocumentFragment();
            for (const row of order) fragment.appendChild(row);
            headerRow.parentNode?.appendChild(fragment);
        } else {
            const sorted = dataRows.slice().sort((left, right) => compareRecords(left, right, column, dir));
            appendRecords(sorted, false);
        }

        currentColumn = column;
        currentDir = dir;
        paint();

        // Date has native ascending/descending URL keys. Preserve the current
        // row-set parameters without adopting defaults from a header link.
        // A postback list's year and units live only in its POST history entry;
        // replaceState would turn that into a GET and lose them on reload.
        if (column.key === 'ascentdate' && !preserveUrl && !postbackSortField()) {
            try {
                const url = new URL(location.href);
                url.searchParams.set('sort', dir === 'asc' ? 'ascentdate' : 'ascentdated');
                history.replaceState(history.state, '', url.href);
            } catch { /* sandboxed */ }
        }
    };

    for (const column of sortable) {
        const control = document.createElement('button');
        control.type = 'button';
        // pbaf-control marks every extension-owned control that the
        // site-wide dark sheet's blanket button/input rules would otherwise
        // repaint; those rules exempt it, so this file owns the bar's theme.
        control.className = 'pbaf-table-sort pbaf-control'
                + (column.key === 'ascentdate' ? ' pbaf-date-sort' : '');
        control.append(column.label);
        const arrow = document.createElement('span');
        arrow.className = 'pbaf-sort-arrow';
        control.appendChild(arrow);
        column.control = control;
        column.arrow = arrow;
        column.cell.replaceChildren(control);

        const toggle = () => {
            const dir: SortDirection = currentColumn && currentColumn.id === column.id
                ? (currentDir === 'asc' ? 'desc' : 'asc')
                : column.defaultDir;
            apply(column, dir);
        };
        control.addEventListener('click', toggle);
        control.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            toggle();
        });
    }

    // Route header clicks held during DOM parsing through the corresponding
    // client-side control now that all native links have been replaced.
    applyInstantSort = target => {
        const column = sortable.find(candidate => candidate.index === target.columnIndex)
                || sortable.find(candidate => candidate.key === target.key);
        if (column) apply(column, target.dir || column.defaultDir);
    };
    sortReady = true;
    if (pendingSortTarget) {
        const target = pendingSortTarget;
        pendingSortTarget = null;
        applyInstantSort(target);
    }
    paint();
    return true;
};

// The bar's complete theme — light values and their dark counterparts —
// lives here and nowhere else. It used to be split between this string and
// a block of per-property !important overrides in src/theme/site-dark-css.ts,
// so every new control needed a developer to remember a second file and
// nothing failed when they didn't. Now dark mode is variable reassignment:
// a control with no dark value is impossible, because there is only one
// value to declare. test/theme/dark-contrast.browser.mts fails if any
// --pbaf-* token lacks a dark counterpart.
const STYLE = `
:root {
    --pbaf-bar-bg: #fff;
    --pbaf-bar-border: #d3d3d3;
    --pbaf-bar-text: #000000;
    --pbaf-bar-shadow: none;
    --pbaf-label: #595959;
    --pbaf-chip-bg: #fff;
    --pbaf-chip-border: #8c8c8c;
    --pbaf-chip-text: #000000;
    --pbaf-chip-off-text: #595959;
    --pbaf-chip-on-bg: #1f5597;
    --pbaf-chip-on-border: #1f5597;
    --pbaf-chip-on-text: #fff;
    --pbaf-count: #595959;
    --pbaf-count-on: #ffffff;
    --pbaf-hover-border: #1f5597;
    --pbaf-hover-text: #1f5597;
    --pbaf-muted: #595959;
    --pbaf-input-text: #000000;
    --pbaf-strong: #000000;
    --pbaf-reset-text: #595959;
    --pbaf-link: #000080;
    --pbaf-sort-text: navy;
    --pbaf-sort-hover: navy;
    --pbaf-focus: #1f5597;
    --pbaf-drag-shadow: 0 1px 4px rgb(0 0 0 / 30%);
}
html[data-bpb-theme="dark"] {
    --pbaf-bar-bg: #202224;
    --pbaf-bar-border: #3a3f45;
    --pbaf-bar-text: #c7c1b8;
    --pbaf-bar-shadow: none;
    --pbaf-label: #9c968c;
    --pbaf-chip-bg: #2b2f34;
    --pbaf-chip-border: #74787c;
    --pbaf-chip-text: #d7d2c9;
    --pbaf-chip-off-text: #a29c92;
    --pbaf-chip-on-bg: #3b75bb;
    --pbaf-chip-on-border: #3b75bb;
    --pbaf-chip-on-text: #ffffff;
    --pbaf-count: #a29c92;
    --pbaf-count-on: #ffffff;
    --pbaf-hover-border: #7ab6ff;
    --pbaf-hover-text: #7ab6ff;
    --pbaf-muted: #b6b0a6;
    --pbaf-input-text: #e6e1d8;
    --pbaf-strong: #f0ece4;
    --pbaf-reset-text: #a29c92;
    --pbaf-link: #7ab6ff;
    --pbaf-sort-text: #7ab6ff;
    --pbaf-sort-hover: #9ecbff;
    --pbaf-drag-shadow: 0 1px 4px rgb(0 0 0 / 30%);
    /* The light ring is too dark for this bar; WCAG 1.4.11 asks for 3:1. */
    --pbaf-focus: #7ab6ff;
}
#pbaf-bar { position: sticky; top: 0; z-index: 400; box-sizing: border-box; max-width: calc(100vw - 24px); margin: 10px 0; padding: 6px 12px;
    background: var(--pbaf-bar-bg); border: 1px solid var(--pbaf-bar-border); box-shadow: var(--pbaf-bar-shadow);
    display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px;
    font: 13px/1.4 Tahoma, Geneva, sans-serif; color: var(--pbaf-bar-text); }
#pbaf-bar * { box-sizing: border-box; }
/* The count and ignored-climber detail can wrap onto another line independently.
   Each control centers in the 32px line the count reserves, so a single-line
   bar keeps equal space above and below. */
.pbaf-label, .pbaf-reset, .pbaf-filter-item { align-self: flex-start; }
.pbaf-label { line-height: 32px; font-weight: 600; color: var(--pbaf-label); margin-right: 2px; }
.pbaf-filter-item { position: relative; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 5px 7px; margin-block: 3px; }
.pbaf-filter-item[data-pbaf-dragging] { z-index: 2; pointer-events: none; }
.pbaf-filter-item[data-pbaf-settling] { z-index: 2; pointer-events: none; }
.pbaf-chip { appearance: none; display: inline-flex; align-items: center; gap: 5px; padding: 3px 11px;
    border: 1px solid var(--pbaf-chip-border); border-radius: 3px; background: var(--pbaf-chip-bg); color: var(--pbaf-chip-text); font: inherit; cursor: grab; touch-action: pan-y;
    transition: border-color .12s, background .12s, color .12s, box-shadow .16s, transform .16s cubic-bezier(.2,.8,.2,1); user-select: none; }
#pbaf-bar[data-pbaf-reordering] :is(.pbaf-chip, .pbaf-month-grip) { cursor: grabbing; }
.pbaf-filter-item[data-pbaf-dragging] .pbaf-chip { transform: scale(1.02); }
.pbaf-filter-item[data-pbaf-dragging] > :is(.pbaf-chip, .pbaf-month-group) { box-shadow: var(--pbaf-drag-shadow);
    translate: var(--pbaf-drag-x, 0) var(--pbaf-drag-y, 0); will-change: translate; }
.pbaf-filter-item[data-pbaf-dragging] > :not(.pbaf-chip, .pbaf-month-group) { opacity: 0; transition: none; }
.pbaf-chip:hover { border-color: var(--pbaf-hover-border); color: var(--pbaf-hover-text); }
.pbaf-chip:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 2px; }
.pbaf-chip[aria-pressed="true"] { background: var(--pbaf-chip-on-bg); border-color: var(--pbaf-chip-on-border); color: var(--pbaf-chip-on-text); }
.pbaf-chip:disabled { opacity: .55; border-color: var(--pbaf-chip-border); color: var(--pbaf-chip-off-text); }
.pbaf-chip:disabled:hover { border-color: var(--pbaf-chip-border); color: var(--pbaf-chip-off-text); }
.pbaf-chip .pbaf-count { font-size: 11px; color: var(--pbaf-count); font-variant-numeric: tabular-nums; }
.pbaf-chip[aria-pressed="true"] .pbaf-count { color: var(--pbaf-count-on); }
.pbaf-beta-group { gap: 0; align-items: stretch; }
.pbaf-beta-group > .pbaf-chip { border-top-right-radius: 0; border-bottom-right-radius: 0; padding-right: 9px; }
.pbaf-beta-group[data-pbaf-dragging] > .pbaf-chip { border-radius: 3px; }
.pbaf-beta-definition { display: inline-flex; align-items: stretch; color: var(--pbaf-muted); font-size: 11px; transition: opacity .12s; }
.pbaf-settings-link { appearance: none; display: inline-flex; align-items: center; justify-content: center;
    padding: 3px 9px 3px 7px; border: 1px solid var(--pbaf-chip-border); border-left: 0; border-radius: 0 3px 3px 0;
    background: var(--pbaf-chip-bg); color: var(--pbaf-count); font: inherit; cursor: pointer;
    transition: border-color .12s, background .12s, color .12s; }
.pbaf-chip[aria-pressed="true"] + .pbaf-beta-definition .pbaf-settings-link {
    background: var(--pbaf-chip-on-bg); border-color: var(--pbaf-chip-on-border); color: var(--pbaf-count-on); }
.pbaf-settings-link:hover, .pbaf-chip[aria-pressed="true"] + .pbaf-beta-definition .pbaf-settings-link:hover {
    border-color: var(--pbaf-hover-border); color: var(--pbaf-hover-text); }
.pbaf-settings-link:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 2px; }
.pbaf-settings-icon { display: block; flex-shrink: 0; }
.pbaf-words { display: inline-flex; align-items: center; gap: 4px; color: var(--pbaf-muted); transition: opacity .12s; }
.pbaf-words[hidden] { display: none; }
.pbaf-words input { width: 4.6em; padding: 2px 5px; border: 1px solid var(--pbaf-chip-border); border-radius: 3px; font: inherit; color: var(--pbaf-input-text); background: var(--pbaf-chip-bg); }
.pbaf-words input:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 1px; }
.pbaf-month-group { display: inline-flex; align-items: center; border-radius: 3px; background: var(--pbaf-bar-bg); }
.pbaf-month-grip { display: grid; place-items: center; flex: none; width: 24px; height: 26px; margin: 0; padding: 0;
    border: 0; border-radius: 3px; background: transparent; color: var(--pbaf-muted); cursor: grab; touch-action: none; user-select: none; }
.pbaf-month-grip::before { content: ""; width: 10px; height: 15px;
    background-image: radial-gradient(circle, currentColor 1.2px, transparent 1.5px); background-size: 5px 5px; }
@media (forced-colors: active) {
    .pbaf-month-grip::before { forced-color-adjust: preserve-parent-color; }
    /* The active fill is gone here, so the grey arrow is the visible one. */
    #pbaf-bar .pbaf-month select[data-active] { --bpb-select-chevron: initial; }
}
.pbaf-month-grip:is(:hover, [aria-expanded="true"]) { background: var(--pbaf-chip-border); color: var(--pbaf-bar-text); }
.pbaf-month-grip:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 1px; }
.pbaf-month { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; color: var(--pbaf-muted); }
.pbaf-month select { font: inherit; cursor: pointer; padding: 3px var(--bpb-select-inset, 8px); min-height: 26px; border-radius: 3px;
    border: 1px solid var(--pbaf-chip-border); background: var(--pbaf-chip-bg); color: var(--pbaf-input-text); }
.pbaf-month select:hover { border-color: var(--pbaf-hover-border); }
.pbaf-month select:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 2px; }
.pbaf-month select[data-active] { --bpb-select-chevron: var(--bpb-select-chevron-light); background: var(--pbaf-chip-on-bg); color: var(--pbaf-chip-on-text); border-color: var(--pbaf-chip-on-border); }
.pbaf-month option, .pbaf-month optgroup { background: var(--pbaf-chip-bg); color: var(--pbaf-input-text); }
@media (max-width: 300px) {
    .pbaf-month-group .pbaf-month { font-size: 12px; }
    .pbaf-month select { --bpb-select-inset: 4px; }
}
.pbaf-spacer { flex: 1 1 auto; }
.pbaf-status { color: var(--pbaf-muted); white-space: nowrap; }
.pbaf-status b, .pbaf-status-slot b { color: var(--pbaf-strong); font-weight: 600; font-variant-numeric: tabular-nums;
    display:inline-block; inline-size:var(--pbaf-status-digits, auto); text-align:right; }
.pbaf-status-slot, .pbaf-ignored-detail { display:grid; align-items:center; }
.pbaf-status-slot { min-block-size:32px; }
.pbaf-status-slot > *, .pbaf-ignored-detail > * { grid-area:1 / 1; }
.pbaf-reservation { visibility:hidden; pointer-events:none; }
.pbaf-ignored-detail { font-size:12px; }
.pbaf-results { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:start; align-self:flex-start;
    gap:4px 8px; min-inline-size:0; max-inline-size:100%; }
.pbaf-results .pbaf-status { white-space:normal; }
/* Keep this group at the end even when it wraps onto a line without the spacer,
   so a chip that widens cannot swing it across a wide bar. */
@media (min-width: 601px) { .pbaf-results { margin-inline-start:auto; } }
#pbaf-bar .pbaf-results > .bpb-report-tools { margin:0; }
.pbaf-ignore-tools:not([hidden]) { display:grid; gap:0; }
#pbaf-bar .pbaf-results > .bpb-report-tools[hidden] { display:none; }
.pbaf-result-utilities { grid-column:1 / -1; }
#pbaf-bar .pbaf-result-utilities[hidden] { display:none; }
/* Wide bars put the ignored detail before the count, where its reserved space
   joins the spacer, so ignored climbers leave no blank second line. The width
   also fits the open trip-report input: opening it must not wrap this group. */
@media (min-width: 1760px) {
    .pbaf-results { grid-template-columns:auto minmax(0,1fr) auto; }
    #pbaf-bar .pbaf-results > .pbaf-ignore-tools:not([hidden]) { display:contents; }
    .pbaf-results > .pbaf-status-slot { grid-area:1 / 2; }
    .pbaf-results .pbaf-ignored-detail { grid-area:1 / 1; align-self:center; margin-inline-end:8px; }
    .pbaf-results .pbaf-ignored-detail > span::before { content:"Ignored: "; }
    .pbaf-results .bpb-report-reveal { grid-area:1 / 3; }
}
/* A short list has only the month filter. Its controls share the same line, and
   the ignored detail ends it. */
#pbaf-bar > .pbaf-month { align-self:flex-start; margin-block:3px; }
#pbaf-bar > .bpb-report-tools { align-self:flex-start; margin:0; }
#pbaf-bar > .pbaf-note { align-self:flex-start; margin-block:7px; }
#pbaf-bar > .bpb-report-tools > .pbaf-status { line-height:32px; }
@media (min-width: 1600px) {
    #pbaf-bar > .bpb-report-tools > .pbaf-ignore-tools:not([hidden]) { grid-auto-flow:column; align-items:baseline; gap:0 8px; }
}
/* Feedback wraps beneath its actions. Its text must not size this right-aligned
   group, or Retry jumps sideways when the message changes or clears. */
.pbaf-result-utilities > .bpb-list-error { flex:0 0 auto; inline-size:0; min-inline-size:100%; }
@media (max-width: 360px) {
    .pbaf-results { display: flex; flex-wrap: wrap; }
    .pbaf-result-utilities { flex-basis: 100%; }
}
.pbaf-table-scroll { max-inline-size:calc(100vw - 24px); overflow-x:auto; }
.pbaf-table-scroll:focus-visible { outline:2px solid var(--pbaf-focus); outline-offset:2px; }
.pbaf-reset { appearance: none; min-height: 28px; margin: 2px 0; padding: 3px 5px; border-radius: 3px;
    border: 1px solid var(--pbaf-hover-border); background: var(--pbaf-bar-bg); color: var(--pbaf-hover-text);
    font: inherit; font-weight: 400; white-space: nowrap; cursor: pointer; }
.pbaf-reset:hover { background: var(--pbaf-chip-on-bg); color: var(--pbaf-chip-on-text); }
.pbaf-reset[aria-disabled="true"] { background: transparent; border-color: var(--pbaf-chip-border);
    color: var(--pbaf-reset-text); cursor: default; }
.pbaf-reset:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 2px; }
.pbaf-order-status, .pbaf-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.pbaf-note { color: var(--pbaf-muted); }
/* The site sheet repaints every <a> with !important, and a link cannot carry
   the pbaf-control exemption without also opting out of the site's link
   semantics elsewhere; this one declaration outranks it from inside the bar. */
#pbaf-bar .pbaf-note a { color: var(--pbaf-link) !important; font-weight: 600; }
#pbaf-bar .pbaf-note a:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 2px; }
.pbaf-table-sort { appearance: none; border: 0; padding: 0; background: transparent; color: var(--pbaf-sort-text);
    font: inherit; font-weight: inherit; cursor: pointer; text-decoration: underline; text-underline-offset: 1px; }
.pbaf-table-sort:hover { color: var(--pbaf-sort-hover); }
.pbaf-table-sort:focus-visible { outline: 2px solid var(--pbaf-focus); outline-offset: 2px; }
.pbaf-sort-arrow { font-size: 10px; opacity: .85; }
@media (prefers-reduced-motion: reduce) {
    .pbaf-chip, .pbaf-beta-definition, .pbaf-settings-link, .pbaf-words { transition: none; }
}
`;

const injectStyle = () => {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);
};

const buildBarShell = () => {
    const bar = document.createElement('div');
    bar.id = 'pbaf-bar';
    const label = document.createElement('span');
    label.className = 'pbaf-label';
    label.textContent = 'Beta filter';
    bar.appendChild(label);
    return bar;
};

// Keep the keyboard focus and hit area in place when resetting disables the action.
const buildResetButton = (reset: () => void) => {
    const button = dom.element('button', {
        type: 'button', class: 'pbaf-reset pbaf-control', text: 'Reset filters',
        title: 'Clear the filters on this list for this visit and future visits',
    });
    button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') !== 'true') reset();
    });
    return button;
};

const buildMonthFilter = (state: FilterState, onChange: () => void) => {
    const option = ({ value, label }: { value: string; label: string }) => dom.element('option', { value, text: label });
    const select = dom.element('select', { class: 'pbaf-control' }, [
        option({ value: '', label: 'All months' }),
        ...MONTH_RANGES.map(option),
        dom.element('optgroup', { label: 'Single month' }, MONTHS.map(option)),
    ]);
    insetSelectArrow(select);
    const label = dom.element('label', { class: 'pbaf-month', text: 'Ascent month' }, select);
    select.addEventListener('change', () => {
        state.month = monthChoice(select.value)?.value ?? '';
        // A condensed list cannot reflect changes to the other filters in another tab.
        saveState({ ...loadState(), month: state.month });
        onChange();
    });
    const sync = () => {
        if (select.value !== state.month) select.value = state.month;
        select.toggleAttribute('data-active', !!state.month);
        return monthChoice(state.month)?.months;
    };
    return { label, sync };
};

// A wide revealed row must not widen the legacy page's enclosing table and
// rewrap the introduction above the toolbar. Keep overflow within the list.
const containAscentTable = (table: HTMLTableElement) => {
    if (!isPeakAscentsPage) return;
    const scroller = document.createElement('div'); scroller.className = 'pbaf-table-scroll';
    scroller.tabIndex = 0; scroller.setAttribute('role', 'region'); scroller.setAttribute('aria-label', 'Ascent list');
    table.before(scroller); scroller.append(table);
};

// Measure the complete, still-unfiltered list once. Native auto layout should
// keep sizing to content, but hiding its widest row must not shrink a column.
const preserveAscentColumnWidths = (header: HTMLTableRowElement) => {
    const cells = Array.from(header.cells);
    const widths = cells.map(cell => cell.getBoundingClientRect().width);
    cells.forEach((cell, index) => {
        if (!widths[index]) return; // DOM-only environments have no layout.
        cell.style.boxSizing = 'border-box';
        cell.style.minWidth = `${widths[index]}px`;
    });
};

// Reserve only the caption's natural size. Hidden controls remain display:none,
// unfocusable and absent from accessibility; the sizing copy is never announced.
const reservedCaption = (element: HTMLElement, caption: string, className: string) => {
    const slot = document.createElement('span'); slot.className = className;
    const size = document.createElement('span'); size.className = 'pbaf-reservation';
    size.setAttribute('aria-hidden', 'true'); size.textContent = caption;
    slot.append(size, element);
    return slot;
};

const readRenderedBuddyList = () => {
    if (!isBuddyListPage || document.readyState === 'loading' || !document.querySelector('#RGridView')) return null;
    const pageCid = numericParam(location.href, 'cid', document.baseURI);
    const ownCid = ownerClimberId(document);
    // The signed-in report endpoint omits cid and derives the owner from
    // the session. An explicit cid must still match that owner so viewing
    // another climber's report can never replace the local cache.
    if (ownCid == null || (pageParams.has('cid') && (pageParams.getAll('cid').length !== 1 || pageCid !== ownCid))) return null;
    const entries = F.parseBuddyDocument(document);
    // Reading the same rendered report again cannot make its data newer.
    // Keep helper acknowledgements identical to the page's cache publication.
    return { ownerCid: ownCid, entries, fetchedAt: Math.floor(performance.timeOrigin) };
};

// Options reads only its own helper tab. A storage notification from another
// page is a wake-up cue, never proof that this navigation succeeded.
if (isBuddyListPage) chrome.runtime.onMessage.addListener((message: { type?: string } | null, sender, sendResponse) => {
    // Chrome 128 omits the URL on tabs.sendMessage but authenticates the
    // extension origin. Keep the narrower page check whenever a URL exists.
    const senderOrigin = (sender as chrome.runtime.MessageSender & { origin?: string }).origin;
    const ownPage = sender.url === undefined
        ? senderOrigin === chrome.runtime.getURL('').replace(/\/$/, '')
        : typeof sender.url === 'string' && sender.url.split(/[?#]/)[0] === chrome.runtime.getURL('options/favorites.html');
    if (message?.type !== F.BUDDY_PAGE_READ_TYPE || sender.id !== chrome.runtime.id || !ownPage) return;
    sendResponse({ url: location.href, cache: readRenderedBuddyList() });
});

const cacheRenderedBuddyList = async () => {
    const cache = readRenderedBuddyList();
    if (!cache) return;
    const snapshot = await beginBuddyCacheRead(chrome, performance.timeOrigin);
    await publishBuddyCache(chrome, snapshot, cache);
};

// Condensed lists can still filter by month and climber. Link to the full
// table for the report, GPS and link columns that are missing here.
const renderCompactNotice = (table: HTMLTableElement) => {
    const params = new URLSearchParams(location.search);
    const pid = params.get('pid');
    if (!pid) return;

    const target = new URLSearchParams({ pid, y: '9999', sort: params.get('sort') || 'ascentdate' });
    const unit = params.get('u');
    if (unit) target.set('u', unit);

    const bar = buildBarShell();
    bar.style.position = 'static';
    const note = document.createElement('span');
    note.className = 'pbaf-note';
    note.append('This condensed view has no trip report / GPS / link data to filter. ');
    const link = document.createElement('a');
    link.href = 'PeakAscents.aspx?' + target.toString();
    link.textContent = 'Show all years with full details →';
    note.appendChild(link);
    bar.appendChild(note);
    table.parentNode?.insertBefore(bar, table);
    containAscentTable(table);
};

const mountCompactFilters = (table: HTMLTableElement, records: AscentRecord[], sections: AscentSection[], hasDate: boolean) => {
    reportStyle(document);
    const tools = document.createElement('span'); tools.className = 'bpb-report-tools';
    const status = document.createElement('span'); status.className = 'pbaf-status'; status.setAttribute('role', 'status');
    status.style.setProperty('--pbaf-status-digits', `${String(records.length).length}ch`);
    const detail = document.createElement('span'); detail.className = 'bpb-report-status';
    const error = document.createElement('span'); error.setAttribute('role', 'status');
    let reveal = false;
    if (!table.id) table.id = 'bpb-ascent-list';
    const button = utilityButton(document, 'Show ignored', () => { reveal = !reveal; render(); });
    button.setAttribute('aria-controls', table.id);
    const retry = utilityButton(document, 'Retry', () => { void ignoredReader?.refresh(); });
    const disclosure = dom.element('span', { class: 'pbaf-ignore-tools' }, [
        button, reservedCaption(detail, 'None match filters', 'pbaf-ignored-detail'),
    ]);
    tools.append(status, disclosure, error, retry);
    const bar = document.getElementById('pbaf-bar');
    const state = loadState();
    const monthFilter = bar && hasDate ? buildMonthFilter(state, () => render()) : null;
    const resetButton = buildResetButton(() => {
        reveal = false;
        if (monthFilter && state.month) {
            state.month = '';
            saveState({ ...loadState(), month: '' });
        }
        render();
    });
    const note = bar?.querySelector('.pbaf-note');
    note?.before(resetButton);
    if (monthFilter) note?.before(monthFilter.label);
    bar?.append(tools);
    const render = () => {
        const ids = new Set(ignoredState.list?.entries.map(entry => entry.cid) || []);
        const months = monthFilter?.sync();
        const result = I.visibility(records, ids, record => !months || months.includes(record.month), reveal);
        resetButton.setAttribute('aria-disabled', String(!months && !(reveal && result.ignored.length)));
        const visible = new Set<AscentRecord>(result.visible);
        for (const record of records) {
            record.visible = visible.has(record);
            record.row.style.display = record.visible ? record.originalDisplay : 'none';
        }
        for (const section of sections) {
            section.visible = section.items.some(item => item.visible);
            section.row.style.display = section.visible ? '' : 'none';
        }
        const shown = document.createElement('b'); shown.textContent = String(result.visible.length);
        const total = document.createElement('b'); total.textContent = String(records.length);
        status.replaceChildren(shown, ' of ', total, ' ascents shown');
        paintReveal(button, detail, result, reveal, 'ascents');
        disclosure.hidden = button.hidden;
        error.textContent = ignoredState.error; retry.hidden = !ignoredState.error;
    };
    updateIgnored = render;
    window.addEventListener('pageshow', event => { if (event.persisted) { reveal = false; render(); void ignoredReader?.refresh(); } });
    render();
};

let startupTable: HTMLTableElement | null = null;
let startupVisibility: string | null = null;
let startupVisibilityPriority = '';
const concealStartupTable = (table: HTMLTableElement) => {
    if (!isAscentListPage || startupTable) return;
    startupTable = table;
    startupVisibility = table.style.getPropertyValue('visibility');
    startupVisibilityPriority = table.style.getPropertyPriority('visibility');
    table.style.setProperty('visibility', 'hidden', 'important');
};
const revealStartupTable = () => {
    if (!startupTable) return;
    if (startupVisibility) {
        startupTable.style.setProperty('visibility', startupVisibility, startupVisibilityPriority);
    } else {
        startupTable.style.removeProperty('visibility');
    }
    startupTable = null;
};

const init = async () => {
    if (document.getElementById('pbaf-bar')) return;
    if (!isAscentListPage && !isSorterOnlyPage) return optOutInstantSort();
    // The page is about to be replaced. Posting before it finishes loading also
    // replaces its history entry, so Back does not return to this stop.
    if (openAllYears(document, location.href)) {
        // Still here after that: the post was stopped or failed. Use this page.
        await new Promise(resolve => setTimeout(resolve, ALL_YEARS_WAIT_MS));
    }

    const table = isBuddyListPage
        ? document.querySelector<HTMLTableElement>('#RGridView')
        : Array.from(document.querySelectorAll<HTMLTableElement>('table.gray')).find(candidate => {
            const candidateHeader = Array.from(candidate.rows)
                .find(row => row.cells.length > 1 && row.cells[0].tagName === 'TH');
            return candidateHeader && Array.from(candidateHeader.querySelectorAll<NativeSortControl>(NATIVE_SORT_CONTROLS))
                .some(control => nativeSortKey(control) !== '');
        });
    if (!table) return optOutInstantSort();
    if (table.dataset.bpbInstantSort === 'ready') return;

    const rows = Array.from(table.rows);
    const headerRow = rows.find(row => row.cells.length > 1 && row.cells[0].tagName === 'TH');
    if (!headerRow) return optOutInstantSort();
    // The page-local filter state is synchronous, but the Has-beta definition,
    // favorites, and optional newest-first setting come from extension storage.
    // Keep only the target data table laid out but unpainted until those owners
    // reconcile, so remembered filtering/sorting never flashes the wrong rows.
    concealStartupTable(table);

    // Column order and presence vary by URL params (y=, u=, per-year views),
    // so columns must be resolved from header text on every load.
    const headerTexts = Array.from(headerRow.cells).map(cell => normalize(cell.textContent).toLowerCase());
    const findColumn = (matcher: (text: string) => boolean) => {
        const index = headerTexts.findIndex(matcher);
        return index === -1 ? null : index;
    };
    const columns = {
        date: isAscentListPage ? findColumn(text => /^ascent\s+date\b/.test(text)) : null,
        tr: findColumn(text => text.startsWith('tr-words')),
        gps: findColumn(text => text === 'gps'),
        link: findColumn(text => text === 'link'),
        climber: findColumn(text => text === 'climber')
    };

    injectStyle();

    const dataRows: AscentRecord[] = [];
    const sections: AscentSection[] = [];
    const preamble: AscentRecord[] = []; // data rows before the first year separator
    let currentSection: AscentSection | null = null;
    let pastHeader = false;
    for (const row of rows) {
        if (!pastHeader) {
            pastHeader = row === headerRow;
            continue;
        }
        if (row.cells.length === 1) {
            // Year separator row (single td with colspan)
            currentSection = { row, items: [], visible: true };
            sections.push(currentSection);
            continue;
        }
        if (row.cells.length < 2) continue;

        const cell = (key: keyof typeof columns) => columns[key] === null ? null : (row.cells[columns[key]] || null);
        const trCell = cell('tr');
        const trMatch = /^TR-(\d+)/.exec(normalize(trCell && trCell.textContent));
        const words = trMatch ? parseInt(trMatch[1], 10) : 0;
        const gpsCell = cell('gps');
        const gps = !!(gpsCell && gpsCell.querySelector('img'));
        const linkCell = cell('link');
        const link = !!(linkCell && linkCell.querySelector('a[href]'));
        // Read the displayed month once, including partial and parenthesized
        // dates. Unknown and year-only dates match only the unfiltered list.
        const date = cell('date');
        const month = date && /^\(?\s*\d{4}-(\d{1,2})\b/.exec(normalize(date.textContent));
        const record: AscentRecord = {
            row,
            month: month ? Number(month[1]) : 0,
            climberId: columns.climber == null ? null : authorInCell(row.cells[columns.climber]),
            originalDisplay: row.style.display,
            words,
            gps,
            link,
            beta: words > 0 || gps || link,
            visible: true
        };
        dataRows.push(record);
        if (currentSection) currentSection.items.push(record);
        else preamble.push(record);
    }
    // Cache even an empty signed-in Buddy List. Zero rows is valid data on
    // this report, not a reason to preserve an older non-empty cache.
    if (isBuddyListPage) void cacheRenderedBuddyList().catch(() => {});
    if (!dataRows.length) return optOutInstantSort();

    // Wire instant table sorting now — synchronously, before the awaited
    // settings read below — so the click guard is released (and any held
    // click replayed) as early as possible, not after the storage round-trip.
    const sorterMounted = setupInstantTableSort({
        headerRow, sections, preamble, rows, dataRows,
        sortEveryHeader: isSorterOnlyPage,
        inferActiveSort: isBuddyListPage,
        preserveUrl: isSorterOnlyPage,
        defaultSortKey: isPeakListPage ? 'rank' : 'ascentdate'
    });
    if (!sorterMounted) return;
    table.dataset.bpbInstantSort = 'ready';

    // These rows have no trip-report, GPS, or external-link beta signals.
    // Sorting is the complete feature on these surfaces: do not mount a
    // misleading filter/compact-view notice or apply ascent-list settings.
    if (isSorterOnlyPage) {
        return;
    }

    // Newest-ascents-first (opt-in). Flip a default oldest-first list to
    // descending once settings resolve — the rows are already in the DOM, so
    // this lands within a frame. Runs before the compact-view return so it
    // applies to date-only lists too.
    const autoSortPromise = settingsPromise.then(s => {
        // A postback list ignores `sort=`, so a newest-first link still
        // arrives oldest-first.
        const urlWantsNewest = !!postbackSortField() && urlSortKey() === 'ascentdated';
        if (!urlWantsNewest && s?.betaSortDateDesc !== true) return;
        // Peakbagger carries the page's current sort into every year-navigation
        // link, so the "All" (y=9999) and per-year links off a default list all
        // arrive as sort=ascentdate. That is the site's default oldest-first
        // order, not a sort anyone chose — exactly what this setting exists to
        // flip — so normalize it to "no sort" the way the sorter above does.
        // Only a genuinely different key (ascentdated, quality, ...) wins.
        const servedSort = servedSortKey();
        if (servedSort && servedSort !== 'ascentdate') return;        // an explicit served sort wins
        if (userSorted || !applyInstantSort) return;                  // never fight a user's click
        applyInstantSort({ columnIndex: -1, key: 'ascentdate', dir: 'desc' });
    });

    if (columns.tr === null && columns.gps === null && columns.link === null) {
        await autoSortPromise;
        renderCompactNotice(table);
        if (isPeakAscentsPage) mountCompactFilters(table, dataRows, sections, columns.date !== null);
        return;
    }

    const total = dataRows.length;
    const counts: Record<ChipKey, number> = {
        beta: dataRows.filter(r => r.beta).length,
        tr: dataRows.filter(r => r.words > 0).length,
        gps: dataRows.filter(r => r.gps).length,
        link: dataRows.filter(r => r.link).length,
        fav: 0,
    };

    // What "has beta" means is user-configurable (extension settings);
    // the default matches any trip report, GPS track, or link.
    let betaCfg = Schema.betaDefinitionFromSettings({});
    const betaCfgFrom = Schema.betaDefinitionFromSettings;
    const betaOf = (record: AscentRecord) =>
        (betaCfg.tr && record.words >= betaCfg.trMinWords) ||
            (betaCfg.gps && record.gps) ||
            (betaCfg.link && record.link);
    const betaParts = (article: boolean) => {
        const parts: string[] = [];
        if (betaCfg.tr) {
            const report = betaCfg.trMinWords > 1
                ? `trip report ≥ ${betaCfg.trMinWords} words`
                : 'trip report';
            parts.push(article ? `a ${report}` : report);
        }
        if (betaCfg.gps) parts.push(article ? 'a GPS track' : 'GPS track');
        if (betaCfg.link) parts.push(article ? 'a link' : 'link');
        return parts;
    };
    const joinOr = (parts: string[]) => parts.length < 2
        ? parts[0]
        : `${parts.slice(0, -1).join(', ')}${parts.length > 2 ? ',' : ''} or ${parts.at(-1)}`;
    const betaTooltip = () => `Only ascents with ${joinOr(betaParts(true))} — hides entries with no climb beta. `
                + 'What counts as beta is configurable in the extension settings. Remembered across visits.';
    const refreshBeta = () => {
        counts.beta = 0;
        for (const record of dataRows) {
            record.beta = betaOf(record);
            if (record.beta) counts.beta++;
        }
        if (chips.beta) {
            const countEl = chips.beta.querySelector('.pbaf-count');
            if (countEl) countEl.textContent = String(counts.beta);
            chips.beta.title = betaTooltip();
        }
    };

    const state = loadState();
    // The Trip report chip's word threshold is per-page UI state and lives
    // in localStorage (state.minWords, above). The "has beta" definition is
    // centralized in extension settings.
    let currentSettings: Record<string, unknown> | null = null;
    try {
        const s = await settingsPromise;
        if (s) {
            currentSettings = s;
            betaCfg = betaCfgFrom(s);
        }
    } catch { /* fall back to defaults */ }
    const orderSetting = isPeakAscentsPage ? 'betaPeakFilterOrder' : 'betaPersonalFilterOrder';
    const localOrderKey = isPeakAscentsPage ? 'peakOrder' : 'personalOrder';
    const syncedOrder = currentSettings?.[orderSetting];
    if (Array.isArray(syncedOrder)) {
        state[localOrderKey] = cleanOrder(syncedOrder, isPeakAscentsPage ? PEAK_FILTER_ORDER : PERSONAL_FILTER_ORDER);
    }
    // Migrate both lists together so exports also preserve the unvisited list.
    const migrateOrders: Record<string, BetaFilterKey[]> = {};
    if (currentSettings && !currentSettings.betaPeakFilterOrder) migrateOrders.betaPeakFilterOrder = [...state.peakOrder];
    if (currentSettings && !currentSettings.betaPersonalFilterOrder) migrateOrders.betaPersonalFilterOrder = [...state.personalOrder];
    if (Object.keys(migrateOrders).length) void S.set(migrateOrders, { onlyIfUnset: true }).catch(() => {});
    if (favoriteSource) { await favoriteSource.ready; favoriteSource.reconcile(); }
    let favoritesSource = favoriteSourceState?.mode || Schema.favoritesSource(currentSettings?.favoritesSource);
    let revealIgnored = false, fullList = false;
    const endFullList = () => {
        // Only the full-list override forces ignored ascents into the results.
        if (fullList) revealIgnored = false;
        fullList = false;
    };
    let renderFrame: number | null = null;
    const bar = buildBarShell();
    const chips: Partial<Record<ChipKey, HTMLButtonElement>> = {};
    const filterItems: Partial<Record<BetaFilterKey, HTMLSpanElement>> = {};
    const orderKey = isPeakAscentsPage ? 'peakOrder' : 'personalOrder';
    let confirmedOrder = [...state[orderKey]];
    let suppressClick: { key: BetaFilterKey; until: number } | null = null;

    const bindReorder = (button: HTMLButtonElement, key: BetaFilterKey, activate: () => void) => {
        button.setAttribute('aria-description',
            'Drag to reorder. With the keyboard, press Alt plus an arrow key.');
        button.setAttribute('aria-keyshortcuts',
            'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown');
        button.addEventListener('click', event => {
            if (suppressClick?.key === key && Date.now() <= suppressClick.until) {
                event.preventDefault();
                return;
            }
            activate();
        });
        button.addEventListener('keydown', event => {
            suppressClick = null;
            moveFilterByKeyboard(key, event);
        });
    };

    const makeChip = (key: ChipKey, label: string, tooltip: string) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pbaf-chip pbaf-control';
        button.title = tooltip;
        button.dataset.filterKey = key;
        const labelEl = document.createElement('span');
        labelEl.className = 'pbaf-chip-label';
        labelEl.textContent = label;
        const count = document.createElement('span');
        count.className = 'pbaf-count';
        count.textContent = String(counts[key]);
        button.append(labelEl, count);

        bindReorder(button, key, () => {
            endFullList();
            state[key] = !state[key];
            saveState(state);
            render();
            if (key === 'fav' && state.fav) void refreshBuddyCache();
        });
        chips[key] = button;
        return button;
    };

    const makeFilterItem = (key: BetaFilterKey, ...children: Node[]) => {
        const item = document.createElement('span');
        item.className = 'pbaf-filter-item';
        item.dataset.filterKey = key;
        item.append(...children);
        filterItems[key] = item;
        return item;
    };

    const refreshFavorites = () => {
        const ids = favoriteSourceState?.ids || new Set<number>();
        favoritesSource = favoriteSourceState?.mode || favoritesSource;
        counts.fav = 0;
        for (const record of dataRows) {
            record.fav = record.climberId != null && ids.has(record.climberId);
            if (record.fav) counts.fav++;
        }
        if (chips.fav) {
            const labelEl = chips.fav.querySelector('.pbaf-chip-label');
            if (labelEl) {
                labelEl.textContent = favoritesSource === 'custom'
                    ? 'Fav climbers' : 'Climbing buddies';
            }
            const countEl = chips.fav.querySelector('.pbaf-count');
            if (countEl) countEl.textContent = String(counts.fav);
            chips.fav.title = favoriteSourceState?.error || (favoriteSourceState?.available
                ? 'Only ascents from your selected climber list. Remembered across visits.'
                : 'Load your Peakbagger Buddy List to filter these ascents.');
            chips.fav.disabled = false;
        }
    };
    const refreshBuddyCache = () => favoriteSource?.refresh({ active: state.fav });

    const wordsWrap = document.createElement('span');
    wordsWrap.className = 'pbaf-words';
    const wordsInput = document.createElement('input');
    wordsInput.type = 'number';
    wordsInput.min = '1';
    wordsInput.step = '1';
    wordsInput.inputMode = 'numeric';
    wordsInput.className = 'pbaf-control';
    wordsInput.setAttribute('aria-label', 'Trip report filter minimum word count');
    wordsInput.value = String(Math.max(1, parseInt(String(state.minWords), 10) || 1));
    wordsWrap.append('Trip report filter: ≥ ', wordsInput, ' words');
    wordsInput.addEventListener('input', () => {
        endFullList();
        const value = parseInt(wordsInput.value, 10);
        state.minWords = Number.isFinite(value) && value > 0 ? value : 1;
        saveState(state);
        scheduleRender();
    });

    const monthFilter = columns.date === null ? null : buildMonthFilter(state, () => {
        endFullList();
        render();
    });
    const spacer = document.createElement('span');
    spacer.className = 'pbaf-spacer';

    const statusEl = document.createElement('span');
    statusEl.className = 'pbaf-status';
    statusEl.setAttribute('aria-live', 'polite');
    if (isPeakAscentsPage) statusEl.style.setProperty('--pbaf-status-digits', `${String(total).length}ch`);

    const orderStatusEl = document.createElement('span');
    orderStatusEl.className = 'pbaf-order-status';
    orderStatusEl.setAttribute('role', 'status');
    orderStatusEl.setAttribute('aria-live', 'polite');

    const resetButton = buildResetButton(() => {
        fullList = false;
        revealIgnored = false;
        // Clear only active controls on this list. Preserve the other list's
        // preferences, both orders, and edits made in another tab.
        const reset: Partial<FilterState> = {};
        if (state.tr) {
            reset.minWords = defaultState().minWords;
            wordsInput.value = String(reset.minWords);
        }
        for (const key of Object.keys(chips) as ChipKey[]) {
            if (state[key]) reset[key] = false;
        }
        if (monthFilter && state.month) reset.month = '';
        if (Object.keys(reset).length) {
            Object.assign(state, reset);
            saveState({ ...loadState(), ...reset });
        }
        render();
    });

    const betaGroup = makeFilterItem('beta');
    betaGroup.classList.add('pbaf-beta-group');
    const betaDefinitionEl = document.createElement('span');
    betaDefinitionEl.className = 'pbaf-beta-definition';
    const betaSettingsLink = document.createElement('button');
    betaSettingsLink.type = 'button';
    betaSettingsLink.className = 'pbaf-settings-link pbaf-control';
    betaSettingsLink.title = 'Change what “Has beta” means in Settings';
    const svgNs = 'http://www.w3.org/2000/svg';
    const betaSettingsIcon = document.createElementNS(svgNs, 'svg');
    betaSettingsIcon.setAttribute('class', 'pbaf-settings-icon');
    betaSettingsIcon.setAttribute('width', '12');
    betaSettingsIcon.setAttribute('height', '12');
    betaSettingsIcon.setAttribute('viewBox', '0 0 16 16');
    betaSettingsIcon.setAttribute('fill', 'none');
    betaSettingsIcon.setAttribute('stroke', 'currentColor');
    betaSettingsIcon.setAttribute('stroke-width', '1.6');
    betaSettingsIcon.setAttribute('stroke-linecap', 'round');
    betaSettingsIcon.setAttribute('stroke-linejoin', 'round');
    betaSettingsIcon.setAttribute('aria-hidden', 'true');
    const gearCircle = document.createElementNS(svgNs, 'circle');
    gearCircle.setAttribute('cx', '8');
    gearCircle.setAttribute('cy', '8');
    gearCircle.setAttribute('r', '2.2');
    const gearPath = document.createElementNS(svgNs, 'path');
    gearPath.setAttribute('d',
        'M13.4 9.6a1.2 1.2 0 0 0 .24 1.32l.04.04a1.45 1.45 0 1 1-2.05 2.05l-.04-.04a1.2 1.2 0 0 0-1.32-.24 '
        + '1.2 1.2 0 0 0-.72 1.1v.12a1.45 1.45 0 0 1-2.9 0v-.06a1.2 1.2 0 0 0-.78-1.1 1.2 1.2 0 0 0-1.32.24l-.04.04a1.45 '
        + '1.45 0 1 1-2.05-2.05l.04-.04a1.2 1.2 0 0 0 .24-1.32 1.2 1.2 0 0 0-1.1-.72H1.5a1.45 1.45 0 0 1 0-2.9h.06a1.2 '
        + '1.2 0 0 0 1.1-.78 1.2 1.2 0 0 0-.24-1.32l-.04-.04a1.45 1.45 0 1 1 2.05-2.05l.04.04a1.2 1.2 0 0 0 1.32.24h.06a1.2 '
        + '1.2 0 0 0 .72-1.1V1.5a1.45 1.45 0 0 1 2.9 0v.06a1.2 1.2 0 0 0 .72 1.1 1.2 1.2 0 0 0 1.32-.24l.04-.04a1.45 1.45 '
        + '0 1 1 2.05 2.05l-.04.04a1.2 1.2 0 0 0-.24 1.32v.06a1.2 1.2 0 0 0 1.1.72h.12a1.45 1.45 0 0 1 0 2.9h-.06a1.2 1.2 0 0 0-1.1.72z');
    betaSettingsIcon.append(gearCircle, gearPath);
    const betaSettingsLabel = document.createElement('span');
    betaSettingsLabel.className = 'pbaf-sr-only';
    betaSettingsLabel.textContent = 'Change what “Has beta” means →';
    betaSettingsLink.append(betaSettingsIcon, betaSettingsLabel);
    let betaSettingsGeneration = 0;
    let suppressKeyboardClick = false;
    const openBetaSettings = async (event: MouseEvent | KeyboardEvent) => {
        if (event.type === 'auxclick' && (event as MouseEvent).button !== 1) return;
        if (event.type === 'click' && (event as MouseEvent).button !== 0) return;
        if (event.type === 'keydown' && !['Enter', ' '].includes((event as KeyboardEvent).key)) return;
        if (event?.isTrusted !== true) return;
        event.preventDefault();
        const generation = `beta-${++betaSettingsGeneration}`;
        const activation = await TrustedAction.issue(
            chrome,
            event,
            'beta-settings',
            generation,
        );
        try {
            const disposition = event.shiftKey
                ? 'new-window'
                : event.metaKey || event.ctrlKey || event.type === 'auxclick'
                    ? 'background-tab'
                    : 'foreground-tab';
            const response = activation && await chrome.runtime.sendMessage({
                type: 'OPEN_BETA_SETTINGS',
                generation,
                activationToken: activation.token,
                disposition,
            }) as { ok?: boolean } | null;
            if (response?.ok) return;
        } catch { /* surface the same actionable failure for worker and transport errors */ }
        betaSettingsLink.textContent = 'Couldn’t open Settings — try again';
        betaSettingsLink.title = 'Reload this page if Settings still will not open.';
    };
    betaSettingsLink.addEventListener('click', event => {
        if (suppressKeyboardClick && event.detail === 0) {
            suppressKeyboardClick = false;
            event.preventDefault();
            return;
        }
        void openBetaSettings(event);
    });
    betaSettingsLink.addEventListener('auxclick', event => { void openBetaSettings(event); });
    betaSettingsLink.addEventListener('keydown', event => {
        if (event.isTrusted !== true || event.repeat
            || !['Enter', ' '].includes(event.key)
            || (!event.shiftKey && !event.ctrlKey && !event.metaKey)) return;
        suppressKeyboardClick = true;
        globalThis.setTimeout(() => { suppressKeyboardClick = false; }, 0);
        void openBetaSettings(event);
    });
    betaDefinitionEl.appendChild(betaSettingsLink);
    betaGroup.append(makeChip('beta', 'Has beta', ''), betaDefinitionEl);

    if (isPeakAscentsPage) makeFilterItem('fav', makeChip('fav', '', ''));
    makeFilterItem('gps', makeChip('gps', 'GPS track',
        'Only ascents with a GPS track.'));
    makeFilterItem('tr',
        makeChip('tr', 'Trip report',
            'Only ascents with a written trip report of at least the chosen word count.'),
        wordsWrap);
    makeFilterItem('link', makeChip('link', 'Link',
        'Only ascents with an external link (blog, Strava, forum, ...).'));

    const visibleOrder = () => state[orderKey].filter(key => filterItems[key]);
    const filterLabel = (key: BetaFilterKey) => key === 'month' ? 'Ascent month'
        : chips[key]?.querySelector('.pbaf-chip-label')?.textContent || 'Filter';
    let closeMonthMenu: (() => void) | undefined;
    if (monthFilter) {
        const grip = dom.element('button', {
            type: 'button', class: 'pbaf-month-grip pbaf-control', 'aria-label': 'Reorder Ascent month',
            title: 'Drag to reorder, click for move options, or press Alt + an arrow key.',
        });
        makeFilterItem('month', dom.element('span', { class: 'pbaf-month-group' }, [grip, monthFilter.label]));
        const menu = createLayoutMenu({
            handle: grip, label: 'Move Ascent month',
            actions: () => {
                const order = visibleOrder();
                return [
                    { label: 'Move earlier', disabled: order[0] === 'month', run: () => moveFilter('month', -1) },
                    { label: 'Move later', disabled: order.at(-1) === 'month', run: () => moveFilter('month', 1) },
                ];
            },
        });
        bindReorder(grip, 'month', menu.toggle);
        closeMonthMenu = () => {
            if (grip.getAttribute('aria-expanded') === 'true' && document.activeElement?.closest('.bpb-layout-menu')) {
                grip.focus({ preventScroll: true });
            }
            menu.close();
        };
    }

    const reorderAnimations = new Map<HTMLElement, Animation>();
    const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const applyFilterOrder = ({ animate = false, draggedItem = null }: { animate?: boolean; draggedItem?: HTMLElement | null } = {}) => {
        const before = animate && !reducedMotion()
            ? new Map(Object.values(filterItems)
                .filter((item): item is HTMLSpanElement => Boolean(item) && item !== draggedItem)
                .map(item => [item, item.getBoundingClientRect()]))
            : null;
        if (before) {
            for (const item of before.keys()) {
                reorderAnimations.get(item)?.cancel();
                reorderAnimations.delete(item);
            }
        }
        // Move siblings around the active control so it retains focus and pointer capture.
        const anchor = draggedItem || document.activeElement?.closest('.pbaf-filter-item');
        let reference = anchor && bar.contains(anchor) ? anchor : spacer;
        for (const key of state[orderKey]) {
            const item = filterItems[key];
            if (item === anchor) reference = spacer;
            else if (item) bar.insertBefore(item, reference);
        }
        if (!before) return;
        for (const [item, first] of before) {
            if (typeof item.animate !== 'function') continue;
            const last = item.getBoundingClientRect();
            const dx = first.left - last.left;
            const dy = first.top - last.top;
            if (Math.abs(dx) < .5 && Math.abs(dy) < .5) continue;
            const animation = item.animate([
                { transform: `translate3d(${dx}px, ${dy}px, 0)` },
                { transform: 'translate3d(0, 0, 0)' },
            ], {
                duration: 280,
                easing: 'cubic-bezier(.2, .8, .2, 1)',
            });
            reorderAnimations.set(item, animation);
            const forget = () => {
                if (reorderAnimations.get(item) === animation) reorderAnimations.delete(item);
            };
            animation.addEventListener?.('finish', forget, { once: true });
            animation.addEventListener?.('cancel', forget, { once: true });
        }
    };
    const announceFilterPosition = (key: BetaFilterKey) => {
        const order = visibleOrder();
        const label = filterLabel(key);
        orderStatusEl.textContent = `${label} moved to position ${order.indexOf(key) + 1} of ${order.length}.`;
    };
    // A sync notification can reach an older tab after a different tab changed the month.
    const saveLocalOrder = () => saveState({ ...loadState(), [orderKey]: [...state[orderKey]] });
    const persistFilterOrder = () => {
        saveLocalOrder();
        void S.set({ [orderSetting]: [...state[orderKey]] }).catch(() => {
            orderStatusEl.textContent = 'Order could not be saved to Settings. Try moving a filter again.';
        });
    };
    const setFilterOrder = (order: readonly BetaFilterKey[], {
        persist = true,
        announce = null,
        animate = false,
        draggedItem = null,
    }: {
        persist?: boolean;
        announce?: BetaFilterKey | null;
        animate?: boolean;
        draggedItem?: HTMLElement | null;
    } = {}) => {
        if (order.length !== state[orderKey].length
                || order.some((key, index) => state[orderKey][index] !== key)) {
            state[orderKey] = [...order];
            applyFilterOrder({ animate, draggedItem });
            if (persist) persistFilterOrder();
            if (announce) announceFilterPosition(announce);
            return true;
        }
        return false;
    };
    const moveFilterBeside = (key: BetaFilterKey, targetKey: BetaFilterKey, after: boolean, options: {
        persist?: boolean;
        announce?: BetaFilterKey | null;
        animate?: boolean;
        draggedItem?: HTMLElement | null;
    }) => {
        if (key === targetKey) return false;
        const order = visibleOrder();
        if (!order.includes(key) || !order.includes(targetKey)) return false;
        const next = order.filter(itemKey => itemKey !== key);
        const targetIndex = next.indexOf(targetKey);
        next.splice(targetIndex + (after ? 1 : 0), 0, key);
        // Missing date columns hide the selector without changing its saved slot.
        let index = 0;
        return setFilterOrder(state[orderKey].map(item => filterItems[item] ? next[index++] : item), options);
    };

    const moveFilter = (key: BetaFilterKey, direction: number) => {
        const order = visibleOrder();
        const from = order.indexOf(key);
        const to = from + direction;
        if (from < 0 || to < 0 || to >= order.length) {
            orderStatusEl.textContent = `${filterLabel(key)} is already ${direction < 0 ? 'first' : 'last'}.`;
            return;
        }
        moveFilterBeside(key, order[to], direction > 0, { announce: key, animate: true });
    };
    const moveFilterByKeyboard = (key: BetaFilterKey, event: KeyboardEvent) => {
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
            : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
                : 0;
        if (!direction) return;
        event.preventDefault();
        moveFilter(key, direction);
    };

    let pointerDrag: PointerDragState | null = null;
    const updateDraggedItemPosition = (drag: PointerDragState, clientX: number, clientY: number) => {
        drag.lastX = clientX;
        drag.lastY = clientY;
        drag.translateX = clientX - drag.startX - (drag.item.offsetLeft - drag.startOffsetLeft);
        drag.translateY = clientY - drag.startY - (drag.item.offsetTop - drag.startOffsetTop);
        drag.item.style.setProperty('--pbaf-drag-x', `${drag.translateX}px`);
        drag.item.style.setProperty('--pbaf-drag-y', `${drag.translateY}px`);
    };
    const settleDraggedItem = (drag: PointerDragState) => {
        const item = drag.item;
        const from = `${drag.translateX || 0}px ${drag.translateY || 0}px`;
        item.removeAttribute('data-pbaf-dragging');
        item.setAttribute('data-pbaf-settling', '');
        item.style.removeProperty('--pbaf-drag-x');
        item.style.removeProperty('--pbaf-drag-y');
        const finish = () => item.removeAttribute('data-pbaf-settling');
        if (reducedMotion() || typeof drag.surface.animate !== 'function'
                || (Math.abs(drag.translateX || 0) < .5 && Math.abs(drag.translateY || 0) < .5)) {
            finish();
            return;
        }
        const animation = drag.surface.animate([
            { translate: from },
            { translate: '0px 0px' },
        ], {
            duration: 220,
            easing: 'cubic-bezier(.2, .8, .2, 1)',
        });
        animation.addEventListener?.('finish', finish, { once: true });
        animation.addEventListener?.('cancel', finish, { once: true });
    };
    const finishPointerReorder = (cancelled: boolean) => {
        if (!pointerDrag) return;
        const drag = pointerDrag;
        pointerDrag = null;
        if (!drag.dragging) return;
        try { drag.handle.releasePointerCapture?.(drag.pointerId); } catch { /* capture may already be released */ }
        bar.removeAttribute('data-pbaf-reordering');
        suppressClick = { key: drag.key, until: Date.now() + 500 };
        if (cancelled) {
            state[orderKey] = drag.startOrder;
            applyFilterOrder({ animate: true, draggedItem: drag.item });
            updateDraggedItemPosition(drag, drag.lastX, drag.lastY);
            settleDraggedItem(drag);
            orderStatusEl.textContent = 'Filter reordering canceled.';
            return;
        }
        settleDraggedItem(drag);
        persistFilterOrder();
        announceFilterPosition(drag.key);
    };
    bar.addEventListener('pointerdown', event => {
        if (pointerDrag || event.isPrimary === false
                || (event.pointerType === 'mouse' && event.button !== 0)) return;
        const target = event.target instanceof Element ? event.target : null;
        const handle = target?.closest<HTMLButtonElement>('.pbaf-chip, .pbaf-month-grip');
        const item = handle?.closest<HTMLSpanElement>('.pbaf-filter-item');
        const key = item?.dataset.filterKey as BetaFilterKey | undefined;
        if (!handle || !item || !key || !state[orderKey].includes(key)) return;
        suppressClick = null;
        pointerDrag = {
            pointerId: event.pointerId,
            key,
            item,
            startX: event.clientX,
            startY: event.clientY,
            lastX: event.clientX,
            lastY: event.clientY,
            startOffsetLeft: item.offsetLeft,
            startOffsetTop: item.offsetTop,
            translateX: 0,
            translateY: 0,
            startOrder: [...state[orderKey]],
            dragging: false,
            handle,
            surface: handle.closest<HTMLElement>('.pbaf-month-group') ?? handle,
        };
    }, true);
    window.addEventListener('pointermove', event => {
        const drag = pointerDrag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        if (!drag.dragging) {
            const dx = event.clientX - drag.startX;
            const dy = event.clientY - drag.startY;
            if (Math.hypot(dx, dy) < 6) return;
            closeMonthMenu?.();
            drag.dragging = true;
            drag.item.setAttribute('data-pbaf-dragging', '');
            bar.setAttribute('data-pbaf-reordering', '');
            try { drag.handle.setPointerCapture?.(drag.pointerId); } catch { /* pointer may already be gone */ }
        }
        if (event.cancelable) event.preventDefault();
        updateDraggedItemPosition(drag, event.clientX, event.clientY);
        const hit = document.elementFromPoint(event.clientX, event.clientY);
        const target = hit?.closest?.<HTMLSpanElement>('.pbaf-filter-item');
        const targetKey = target?.dataset.filterKey as BetaFilterKey | undefined;
        if (!target || !targetKey || targetKey === drag.key) return;
        const targetHasLayout = target.offsetWidth > 0 || target.offsetHeight > 0;
        const barRect = bar.getBoundingClientRect();
        const rect = targetHasLayout
            ? {
                left: barRect.left + bar.clientLeft + target.offsetLeft,
                top: barRect.top + bar.clientTop + target.offsetTop,
                width: target.offsetWidth,
                height: target.offsetHeight,
                bottom: barRect.top + bar.clientTop + target.offsetTop + target.offsetHeight,
            }
            : target.getBoundingClientRect();
        const sameRow = event.clientY >= rect.top && event.clientY <= rect.bottom;
        const after = sameRow
            ? event.clientX > rect.left + rect.width / 2
            : event.clientY > rect.top + rect.height / 2;
        if (moveFilterBeside(drag.key, targetKey, after, {
            persist: false,
            animate: true,
            draggedItem: drag.item,
        })) updateDraggedItemPosition(drag, event.clientX, event.clientY);
    }, { capture: true, passive: false });
    window.addEventListener('pointerup', event => {
        if (pointerDrag && event.pointerId === pointerDrag.pointerId) finishPointerReorder(false);
    }, true);
    window.addEventListener('pointercancel', event => {
        if (pointerDrag && event.pointerId === pointerDrag.pointerId) finishPointerReorder(true);
    }, true);
    window.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !pointerDrag?.dragging) return;
        event.preventDefault();
        finishPointerReorder(true);
    }, true);
    window.addEventListener('blur', () => finishPointerReorder(true));

    reportStyle(document);
    const ignoreTools = document.createElement('span'); ignoreTools.className = 'bpb-report-tools pbaf-ignore-tools';
    const ignoredStatus = document.createElement('span'); ignoredStatus.className = 'bpb-report-status';
    const ignoreError = document.createElement('span'); ignoreError.className = 'bpb-list-error'; ignoreError.setAttribute('role', 'status');
    if (!table.id) table.id = 'bpb-ascent-list';
    const revealButton = utilityButton(document, 'Show ignored', () => {
        fullList = false; revealIgnored = !revealIgnored; render();
    });
    revealButton.setAttribute('aria-controls', table.id);
    const fullButton = utilityButton(document, 'View full list', () => { fullList = true; revealIgnored = true; render(); });
    const restoreFilters = utilityButton(document, 'Restore filters', () => { fullList = false; revealIgnored = false; render(); });
    let retryBusy = false;
    const retryLists = utilityButton(document, 'Retry', async () => {
        if (retryBusy) return;
        retryBusy = true; render();
        try { await Promise.all([ignoredReader?.refresh(), favoriteSource?.retry()]); }
        finally { retryBusy = false; render(); }
    });
    retryLists.addEventListener('blur', () => render());
    const accountLinks = accountRecovery(document, chrome);
    const ignoredDetail = reservedCaption(ignoredStatus, 'None match filters', 'pbaf-ignored-detail');
    ignoreTools.append(revealButton, ignoredDetail);
    const resultUtilities = document.createElement('span'); resultUtilities.className = 'bpb-report-tools pbaf-result-utilities';
    const auxiliaryControls = [retryLists, accountLinks, fullButton, restoreFilters, ignoreError];
    const statusSlot = reservedCaption(statusEl, `Showing ${total} of ${total} ascents`, 'pbaf-status-slot');
    statusSlot.style.setProperty('--pbaf-status-digits', `${String(total).length}ch`);
    const totalSize = document.createElement('b'); totalSize.textContent = String(total);
    statusSlot.firstElementChild?.replaceChildren('Showing ', totalSize, ' of ', totalSize.cloneNode(true), ` ascent${total === 1 ? '' : 's'}`);
    const results = document.createElement('span'); results.className = 'pbaf-results';
    if (isPeakAscentsPage) {
        resultUtilities.append(...auxiliaryControls);
        results.append(statusSlot, ignoreTools, resultUtilities);
    }
    const emptyBody = document.createElement('tbody'); emptyBody.dataset.bpbEmpty = 'true';
    const emptyRow = document.createElement('tr'); const emptyCell = document.createElement('td');
    emptyCell.colSpan = headerRow.cells.length; emptyCell.setAttribute('role', 'status');
    emptyRow.append(emptyCell); emptyBody.append(emptyRow);
    if (isPeakAscentsPage) table.append(emptyBody);
    bar.append(
        resetButton,
        ...state[orderKey].map(key => filterItems[key]).filter((item): item is HTMLSpanElement => Boolean(item)),
        spacer, isPeakAscentsPage ? results : statusSlot, orderStatusEl,
    );
    refreshBeta();
    refreshFavorites();

    const render = () => {
        if (renderFrame !== null) {
            cancelAnimationFrame(renderFrame);
            renderFrame = null;
        }
        for (const [key, chip] of Object.entries(chips) as [ChipKey, HTMLButtonElement | undefined][]) {
            if (!chip) continue;
            const active = !!state[key];
            chip.setAttribute('aria-pressed', String(active));
        }
        wordsWrap.hidden = !state.tr;

        const minWords = Math.max(1, parseInt(String(state.minWords), 10) || 1);
        // Both list types share saved toggles, but only peak lists expose and
        // load the climber filter. Preserve its preference without applying it
        // invisibly on a personal ascent list.
        const favoritesActive = isPeakAscentsPage && state.fav;
        const months = monthFilter?.sync();
        const ids = new Set(ignoredState.list?.entries.map(entry => entry.cid) || []);
        const ordinary = (record: AscentRecord) => fullList || ((!state.beta || record.beta)
            && (!months || months.includes(record.month))
            && (!state.tr || record.words >= minWords) && (!state.gps || record.gps)
            && (!state.link || record.link) && (!favoritesActive || Boolean(record.fav)));
        const computeVisibility = I.visibility as unknown as (
            items: AscentRecord[],
            ignoredIds: Set<number>,
            matches: (record: AscentRecord) => boolean,
            reveal: boolean,
        ) => { visible: AscentRecord[]; ignored: AscentRecord[]; ignoredMatches: number };
        const result = computeVisibility(dataRows, isPeakAscentsPage ? ids : new Set(), ordinary, revealIgnored);
        const visibleRows = new Set<AscentRecord>(result.visible);
        const shown = result.visible.length;
        for (const record of dataRows) {
            const visible = visibleRows.has(record);
            if (record.visible !== visible) {
                record.visible = visible;
                record.row.style.display = visible ? record.originalDisplay : 'none';
            }
        }
        if (isPeakAscentsPage) {
            paintReveal(revealButton, ignoredStatus, result, revealIgnored, 'ascents');
            ignoreTools.hidden = revealButton.hidden;
            ignoreError.textContent = ignoredState.error || (state.fav ? favoriteSourceState?.error || '' : '');
            if (state.fav && favoriteSourceState?.loading && !retryBusy) ignoreError.textContent = 'Loading climbing buddies…';
            accountLinks.hidden = !(state.fav && favoriteSourceState?.accountRequired);
            retryLists.hidden = !retryBusy && document.activeElement !== retryLists
                && ((!accountLinks.hidden && !ignoredState.error)
                    || !ignoreError.textContent || ignoreError.textContent === 'Loading climbing buddies…');
            retryLists.setAttribute('aria-busy', String(retryBusy));
            retryLists.setAttribute('aria-disabled', String(retryBusy));
            fullButton.hidden = shown > 0 || fullList;
            restoreFilters.hidden = !fullList;
            emptyBody.hidden = shown > 0;
            emptyCell.textContent = ignoreError.textContent || (result.ignored.length === total && !revealIgnored
                ? `All ${total} loaded ascents are from ignored climbers.` : 'No ascents match your filters.');
            for (const [key, chip] of Object.entries(chips) as [ChipKey, HTMLButtonElement | undefined][]) {
                if (!chip) continue;
                const matches = dataRows.filter(record => key === 'tr' ? record.words > 0 : Boolean(record[key]));
                const count = matches.filter(record => revealIgnored || (record.climberId == null || !ids.has(record.climberId))).length;
                const badge = chip.querySelector<HTMLSpanElement>('.pbaf-count');
                if (!badge) continue;
                // A revealed ascent can cross a digit boundary. Keep chip widths
                // stable so the toolbar cannot wrap onto a different line.
                badge.style.inlineSize = `calc(${String(matches.length).length}ch + 1px)`;
                badge.hidden = key === 'fav' && !favoriteSourceState?.available;
                badge.textContent = badge.hidden ? '' : String(count);
            }
        }
        for (const section of sections) {
            const visible = section.items.some(item => item.visible);
            if (section.visible !== visible) {
                section.visible = visible;
                section.row.style.display = visible ? '' : 'none';
            }
        }

        const filtersActive = state.beta || state.tr || state.gps || state.link || favoritesActive || !!months || fullList;
        const anyActive = filtersActive || (isPeakAscentsPage && result.ignored.length > 0);
        statusEl.textContent = '';
        const strong = document.createElement('b');
        if (anyActive) {
            strong.textContent = String(shown);
            const totalEl = document.createElement('b');
            totalEl.textContent = String(total);
            statusEl.append('Showing ', strong, ' of ', totalEl, ` ascent${total === 1 ? '' : 's'}`);
        } else {
            strong.textContent = String(total);
            statusEl.append(strong, ` ascent${total === 1 ? '' : 's'}`);
        }
        resetButton.setAttribute('aria-disabled', String(!filtersActive && !(revealIgnored && result.ignored.length)));
        resultUtilities.hidden = auxiliaryControls.every(control => control.hidden || !control.textContent);
    };

    const scheduleRender = () => {
        if (renderFrame !== null) return;
        renderFrame = requestAnimationFrame(() => {
            renderFrame = null;
            render();
        });
    };

    updateIgnored = render;
    updateFavoriteSource = () => { refreshFavorites(); render(); };
    table.parentNode?.insertBefore(bar, table);
    containAscentTable(table);
    preserveAscentColumnWidths(headerRow);
    render();
    if (state.fav) void refreshBuddyCache();

    window.addEventListener('pagehide', () => {
        if (renderFrame !== null) cancelAnimationFrame(renderFrame);
        renderFrame = null;
    }, { once: true });

    window.addEventListener('pageshow', event => { if (event.persisted) {
        revealIgnored = false; fullList = false; render(); void ignoredReader?.refresh(); void favoriteSource?.resume();
    } });
    window.addEventListener('pagehide', () => favoriteSource?.pause());

    // Re-apply the beta definition if it changes in the options page /
    // another tab. (The Trip report word threshold is local UI state.)
    S.subscribe((settings: Record<string, unknown>) => {
        const rawOrder = settings[orderSetting];
        const nextOrder = cleanOrder(rawOrder, isPeakAscentsPage ? PEAK_FILTER_ORDER : PERSONAL_FILTER_ORDER);
        if (nextOrder.some((key, index) => confirmedOrder[index] !== key)) {
            confirmedOrder = [...nextOrder];
            // An echo of our last move must not interrupt the next drag or open menu.
            const committedOrder = pointerDrag?.startOrder ?? state[orderKey];
            if (nextOrder.some((key, index) => committedOrder[index] !== key)) {
                closeMonthMenu?.();
                finishPointerReorder(true);
                setFilterOrder(nextOrder, { persist: false });
                saveLocalOrder();
            }
        }
        const nextBeta = betaCfgFrom(settings);
        const nextSource = Schema.favoritesSource(settings.favoritesSource);
        let changed = false;
        if (JSON.stringify(nextBeta) !== JSON.stringify(betaCfg)) {
            betaCfg = nextBeta;
            refreshBeta();
            changed = true;
        }
        if (nextSource !== favoritesSource) {
            favoritesSource = nextSource;
            refreshFavorites();
            changed = true;
        }
        if (changed) render();
        if (state.fav) void refreshBuddyCache();
    });
};

// Any unexpected failure after the click guard is installed must release
// held sort clicks back to native navigation instead of swallowing them.
const start = () => init().catch(error => {
    optOutInstantSort();
    console.error('Better Peakbagger ascent filter failed:', error);
}).finally(revealStartupTable);

if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', start);
} else {
    start();
}
