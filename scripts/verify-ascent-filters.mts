/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/// <reference types="chrome" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/* global document, window, getComputedStyle */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { projectRoot, withOfflineFixturePage } from './browser-verification-fixtures.mts';

export interface AscentFiltersVariant {
    name: string;
    theme: string;
    width: number;
    zoom: number;
    [field: string]: unknown;
}

export interface AscentFiltersHelpers {
    asset: (file: string) => Promise<Buffer>;
    capture: (page: Page, label: string, reference?: boolean) => Promise<unknown>;
}

type FilterProbeGlobal = typeof globalThis & { __clearIgnores?: () => void };

// Native table/host CSS and shipped bundle; storage and icon images are stubbed.
// No live Peakbagger requests, accounts, manifest or worker are exercised here.
export async function verifyAscentFilters(
    page: Page,
    origin: string,
    variant: AscentFiltersVariant,
    { asset, capture }: AscentFiltersHelpers,
): Promise<void> {
    const markup = await readFile(path.join(projectRoot, 'test/fixtures/peakascents/1039-default-full-columns.html'), 'utf8');
    const { html, favorite, ignored } = await withOfflineFixturePage(page.context(), fixturePage =>
        fixturePage.evaluate(({ source, baseUrl }) => {
            const doc = new DOMParser().parseFromString(source, 'text/html');
            doc.querySelectorAll('script').forEach(script => script.remove());
            const table = doc.querySelector<HTMLTableElement>('table.gray')!;
            const rows = [...table.rows].filter(row => row.cells.length > 1 && row.cells[0].tagName === 'TD');
            const cid = (row: HTMLTableRowElement): number => {
                const href = row.cells[0].querySelector('a')!.getAttribute('href')!;
                return Number(new URL(href, baseUrl).searchParams.get('cid'));
            };
            const favoriteCid = cid(rows[0]);
            const ignoredCid = cid(rows.find(row => cid(row) !== favoriteCid)!);
            // A long, filtered-out name exposes column shrinkage while keeping
            // the surrounding native page structure.
            const other = rows.find(row => ![favoriteCid, ignoredCid].includes(cid(row)))!;
            other.cells[0].querySelector('a')!.textContent = 'A climber with a considerably longer family name';
            table.insertAdjacentHTML('afterend', '<p id="filter-following">Following native content</p>');
            const serializer = new XMLSerializer();
            return {
                html: [...doc.childNodes].map(node => node === doc.documentElement
                    ? doc.documentElement.outerHTML : serializer.serializeToString(node)).join(''),
                favorite: favoriteCid,
                ignored: ignoredCid,
            };
        }, { source: markup, baseUrl: origin }));
    await page.route('**/*', route => new URL(route.request().url()).pathname === '/climber/PeakAscents.aspx'
        ? route.fulfill({ contentType: 'text/html', body: html })
        : route.request().resourceType() === 'image' ? route.fulfill({ contentType: 'image/svg+xml',
            body: /(?:mewallp|banner|header)/i.test(route.request().url())
                ? '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
                : '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><path d="M2 14 8 2 14 14Z" fill="none" stroke="green"/></svg>' }) : route.abort());
    await page.addInitScript(({ theme, favorite: favoriteCid, ignored: ignoredCid }: { theme: string; favorite: number; ignored: number }) => {
        const entry = (climberId: number) => ({ cid: climberId, name: 'Fixture climber', addedAt: 1, source: 'manual' });
        const data: Record<string, unknown> = { bpbFavoriteClimbers: { schemaVersion: 1, entries: [entry(favoriteCid)] },
            bpbIgnoredClimbers: { schemaVersion: 1, revision: 1, entries: [entry(ignoredCid)] } };
        const listeners = new Set<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void>();
        (globalThis as FilterProbeGlobal).__clearIgnores = () => {
            data.bpbIgnoredClimbers = { schemaVersion: 1, revision: 2, entries: [] };
            listeners.forEach(listener => listener({ bpbIgnoredClimbers: { newValue: data.bpbIgnoredClimbers } }, 'local'));
        };
        globalThis.chrome = { storage: {
            local: { get: async () => data, set: async (values: Record<string, unknown>) => Object.assign(data, values) },
            sync: { get: async () => ({ bpbSettings: { theme, favoritesSource: 'custom' } }) },
            onChanged: {
                addListener: (listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => listeners.add(listener),
                removeListener: (listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => listeners.delete(listener),
            },
        }, runtime: { getURL: (file: string) => `https://extension.invalid/${file}`, sendMessage: async () => ({ ok: true }) } } as unknown as typeof chrome;
    }, { ...variant, favorite, ignored });
    await page.goto(`${origin}/climber/PeakAscents.aspx?pid=1039`);
    await page.evaluate((theme: string) => { document.documentElement.dataset.bpbTheme = theme; }, variant.theme);
    await page.addScriptTag({ content: (await asset('content/theme.js')).toString() });
    await page.addScriptTag({ content: (await asset('content/ascent-filter.js')).toString() });
    await page.waitForFunction(() => document.querySelector('#pbaf-bar .pbaf-chip[aria-pressed="false"]')
        && document.querySelector<HTMLElement>('table.gray')?.style.visibility !== 'hidden');
    // Start at the top: a short filtered list may be smaller than the viewport,
    // where native scroll-range clamping would obscure the toolbar defect.
    const snapshot = () => page.evaluate(() => {
        const box = (element: Element) => {
            const r = element.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
        };
        const grayTable = document.querySelector<HTMLTableElement>('table.gray')!;
        const header = [...grayTable.rows].find(row => row.cells[0]?.tagName === 'TH')!;
        return { bar: box(document.getElementById('pbaf-bar')!), heading: box(document.querySelector('h1')!),
            filters: [...document.querySelectorAll('.pbaf-chip, .pbaf-month-grip, .pbaf-month select, .pbaf-reset')].map(box), columns: [...header.cells].map(box),
            table: box(grayTable), following: box(document.getElementById('filter-following')!),
            scrollY: window.scrollY, scrollWidth: document.documentElement.scrollWidth, viewport: window.innerWidth };
    });
    type Snapshot = Awaited<ReturnType<typeof snapshot>>;
    const stable = async (before: Snapshot, label: string) => {
        const after = await snapshot();
        for (const [name, previous, current] of [
            ['toolbar', [before.bar], [after.bar]], ['heading', [before.heading], [after.heading]],
            ['filter', before.filters, after.filters], ['column', before.columns, after.columns],
        ] as const) for (let i = 0; i < previous.length; i++) for (const key of ['x', 'y', 'width', 'height'] as const) {
            assert.ok(Math.abs(previous[i][key] - current[i][key]) <= 1,
                `${label}: ${name} ${i} ${key} jumped ${current[i][key] - previous[i][key]}px`);
        }
        assert.equal(after.scrollY, before.scrollY, `${label}: reading position moved`);
        assert.ok(after.scrollWidth <= Math.max(before.scrollWidth, after.viewport) + 1,
            `${label}: filtering added horizontal overflow to the legacy page`);
        // Filtering deliberately changes list length; following content must
        // follow that height change exactly, with no extra toolbar displacement.
        assert.ok(Math.abs((after.following.y - before.following.y) - (after.table.height - before.table.height)) <= 1,
            `${label}: following native content moved beyond the intended list-height change`);
    };
    const assertEvenToolbar = ({ bar, filters }: Snapshot, label: string) => {
        for (const [index, control] of filters.entries()) {
            const above = control.y - bar.y;
            const below = bar.y + bar.height - control.y - control.height;
            assert.ok(Math.abs(above - below) <= 1, `${label}: toolbar control ${index} has ${above}px above and ${below}px below`);
        }
    };
    await capture(page, `${variant.name}-ascent-filters-idle`);
    const before = await snapshot();
    const month = page.getByRole('combobox', { name: 'Ascent month' });
    await month.evaluate((control: HTMLElement) => control.focus({ preventScroll: true }));
    await page.keyboard.press('f');
    await page.waitForFunction(() => document.querySelector('.pbaf-status')?.textContent === 'Showing 2 of 60 ascents');
    assert.equal(await month.inputValue(), '2', 'keyboard selection finds both February ascents');
    assert.equal(await month.evaluate(control => document.activeElement === control), true);
    await stable(before, 'February by keyboard');
    await month.selectOption({ label: 'Sep–Nov' });
    await stable(before, 'month range');
    await month.selectOption({ label: 'September' });
    await stable(before, 'long month name');
    // Stable grid boxes can still let the count paint over an adjacent action.
    const overlap = await page.locator('.pbaf-status').evaluate(status => {
        const text = document.createRange();
        text.selectNodeContents(status);
        return [...document.querySelectorAll('.pbaf-reset, .bpb-report-reveal')].some(action => {
            const bounds = action.getBoundingClientRect();
            return [...text.getClientRects()].some(rect => rect.right > bounds.left && rect.left < bounds.right
                && rect.bottom > bounds.top && rect.top < bounds.bottom);
        });
    });
    assert.equal(overlap, false, 'the ascent count must not overlap Reset filters or Show ignored');
    await capture(page, `${variant.name}-ascent-filters-month`);
    await month.selectOption({ label: 'All months' });
    await stable(before, 'all months');
    for (const key of ['fav', 'gps', 'link', 'beta']) {
        const chip = page.locator(`.pbaf-chip[data-filter-key="${key}"]`);
        await chip.evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
        for (let cycle = 0; cycle < 2; cycle++) {
            await page.keyboard.press('Enter');
            await page.waitForFunction((filterKey: string) => document.querySelector(`.pbaf-chip[data-filter-key="${filterKey}"]`)!.getAttribute('aria-pressed') === 'true', key);
            await stable(before, `${key} enabled`);
            assert.equal(await chip.evaluate(button => document.activeElement === button), true, 'filter keeps keyboard focus');
            if (key === 'fav' && cycle === 0) {
                await page.waitForFunction((fill: string) => getComputedStyle(document.querySelector('.pbaf-chip[data-filter-key="fav"]')!).backgroundColor === fill,
                    variant.theme === 'dark' ? 'rgb(59, 117, 187)' : 'rgb(31, 85, 151)');
                await capture(page, `${variant.name}-ascent-filters-selected`);
            }
            await page.keyboard.press('Space');
            await page.waitForFunction((filterKey: string) => document.querySelector(`.pbaf-chip[data-filter-key="${filterKey}"]`)!.getAttribute('aria-pressed') === 'false', key);
            await stable(before, `${key} disabled`);
        }
    }
    const reset = page.getByRole('button', { name: 'Reset filters' });
    assert.equal(await reset.isVisible(), true);
    assert.equal(await reset.isDisabled(), true);
    const note = page.locator('.bpb-report-reveal');
    await note.evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
    for (const pressed of ['true', 'false']) {
        await page.keyboard.press('Enter');
        await page.waitForFunction((expectedPressed: string) => document.querySelector('.bpb-report-reveal')!.getAttribute('aria-pressed') === expectedPressed, pressed);
        await stable(before, `ignored reveal ${pressed}`);
    }
    if (variant.width === 1280 && variant.zoom === 1) {
        await page.setViewportSize({ width: 2048, height: 900 });
        const wide = await snapshot();
        assertEvenToolbar(wide, 'with ignored climbers');
        await capture(page, `${variant.name}-ascent-filters-wide-ignored`);
        const target = (await page.locator('.pbaf-chip[data-filter-key="fav"]').boundingBox())!;
        // Click the same physical point twice: selection must not move the
        // active pointer target, including on the user's wider screenshot size.
        for (const pressed of ['true', 'false']) {
            await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
            await page.waitForFunction((expectedPressed: string) => document.querySelector('.pbaf-chip[data-filter-key="fav"]')!.getAttribute('aria-pressed') === expectedPressed, pressed);
            await stable(wide, `wide favorite ${pressed}`);
            await capture(page, `${variant.name}-ascent-filters-wide-${pressed}`);
        }
        // Opening the word input deliberately moves the later filters. It must not
        // push the count onto a new line and drop the table.
        for (const width of [1512, 1760, 2048]) {
            await page.setViewportSize({ width, height: 900 });
            const closed = await snapshot();
            for (const pressed of ['true', 'false']) {
                await page.locator('.pbaf-chip[data-filter-key="tr"]').evaluate((button: HTMLElement) => button.click());
                await page.waitForFunction((open: boolean) => document.querySelector<HTMLElement>('.pbaf-words')!.hidden !== open, pressed === 'true');
                const current = await snapshot();
                assert.ok(Math.abs(current.bar.height - closed.bar.height) <= 1 && Math.abs(current.table.y - closed.table.y) <= 1,
                    `${width}px, trip reports ${pressed}: toolbar height went from ${closed.bar.height}px to ${current.bar.height}px`);
            }
        }
        await page.setViewportSize({ width: variant.width, height: 900 });
    }
    await page.evaluate(() => (globalThis as FilterProbeGlobal).__clearIgnores!());
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.bpb-report-reveal')!.hidden);
    const noIgnores = await snapshot();
    if (variant.width === 1280 && variant.zoom === 1) {
        // On one line the taller count row must not leave spare room under the controls.
        await page.setViewportSize({ width: 2048, height: 900 });
        assertEvenToolbar(await snapshot(), 'without ignored climbers');
        await capture(page, `${variant.name}-ascent-filters-single-line`);
        await page.setViewportSize({ width: variant.width, height: 900 });
    }
    const favoriteChip = page.locator('.pbaf-chip[data-filter-key="fav"]');
    await favoriteChip.evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await stable(noIgnores, 'favorite enabled without ignores');
    assert.equal(await reset.isEnabled(), true);
    await reset.evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    assert.equal(await reset.isDisabled(), true);
    assert.equal(await reset.evaluate(button => document.activeElement === button), true);
    await stable(noIgnores, 'reset filters without ignores');
    assert.equal(await page.locator('table.gray').evaluate(grayTable => getComputedStyle(grayTable).tableLayout), 'auto',
        'preserve native content-driven table layout');
    if (variant.zoom > 1) {
        // Frame the whole toolbar for visual review at enlarged sizes. This
        // deliberate test-runner scroll occurs after every scroll assertion.
        await favoriteChip.evaluate((button: HTMLElement) => button.click());
        await page.waitForFunction((fill: string) => getComputedStyle(document.querySelector('.pbaf-chip[data-filter-key="fav"]')!).backgroundColor === fill,
            variant.theme === 'dark' ? 'rgb(59, 117, 187)' : 'rgb(31, 85, 151)');
        await page.locator('#pbaf-bar').evaluate(bar => bar.scrollIntoView({ block: 'start' }));
        await capture(page, `${variant.name}-ascent-filters-enlarged`);
    }
}
