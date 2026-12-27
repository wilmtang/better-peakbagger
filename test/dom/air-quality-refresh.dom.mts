/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Refreshing Air Quality across a daylight-saving change keeps the same hour in
// view and nothing around it moves. Time and provider responses are stubbed;
// the native markup and shipped CSS are real.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { defineDomSuite, type DomCase, type DomContext } from '../../scripts/dom-tier.mts';
import { airQualityFixture } from '../helpers/air-quality-fixture.mts';
import { bundleFixtureScript } from './source-module.mts';

type AirWindow = Window & {
    airClock: number;
    airView: { panel: HTMLElement; select(visible: boolean): void; dispose(): void };
    mountAirQuality(point: { latitude: number; longitude: number }): void;
};
const HOUR = 3_600_000;
const HTML = (await readFile(new URL('../fixtures/pages/peak-rainier.html', import.meta.url), 'utf8'))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/background-image\s*:\s*url\([^)]*\)\s*;?/gi, '').replace(/<link\b[^>]*>/gi, '').replace(/<img\b[^>]*>/gi, '')
    .replace('</head>', `${['card', 'peak-weather', 'weather-hourly-table'].map(name => `<link rel="stylesheet" href="/dist/css/${name}.css">`).join('')}</head>`);
const SCRIPT = `
    import { createAirQualityView } from './src/weather/air-quality-view.ts';
    window.mountAirQuality = point => {
        window.airView = createAirQualityView({ readLocation: () => point, available: () => true });
        document.getElementById('bpb-peak-weather').append(window.airView.panel);
        window.airView.select(true);
    };
`;

interface Scenario { name: string; now: number; point: { latitude: number; longitude: number }; next: RegExp }
const SCENARIOS: Scenario[] = [
    // 01:30 PDT; the next hour is 01:30 PST.
    { name: 'pacific', now: Date.parse('2024-11-03T08:30:00Z'), point: { latitude: 46.85, longitude: -121.75 }, next: /01:00 AM PST/ },
    // A half-hour daylight-saving step.
    { name: 'lord howe', now: Date.parse('2024-04-06T14:30:00Z'), point: { latitude: -31.55, longitude: 159.08 }, next: /01:30 AM GMT\+10:30/ },
];

const measure = (page: DomContext['page']) => page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('.bpb-air-hours')!, box = list.getBoundingClientRect();
    const table = document.querySelector<HTMLTableElement>('.bpb-air-table')!, hours = [...table.tHead!.rows[1]!.cells];
    const pinned = hours[0]!.getBoundingClientRect().width;
    const visible = hours.slice(1).find(cell => cell.getBoundingClientRect().right > box.left + pinned)!;
    return { first: visible.dataset.airTime, offset: visible.getBoundingClientRect().left - box.left, height: box.height,
        button: document.querySelector('[aria-label="Refresh air quality"]')!.getBoundingClientRect().top,
        following: document.getElementById('after-weather')!.getBoundingClientRect().top, scroll: window.scrollY,
        selected: table.querySelector<HTMLElement>('[aria-current="time"]')?.dataset.airTime };
});

const refreshCase = (scenario: Scenario, width: number): DomCase => ({
    name: `an hourly refresh keeps its place across the ${scenario.name} clock change at ${width}px`,
    viewport: { width, height: 1000 },
    async run(context) {
        const { page } = context;
        let requests = 0;
        await page.addInitScript(clock => {
            const owner = window as unknown as AirWindow;
            owner.airClock = clock;
            Date.now = () => owner.airClock;
        }, scenario.now);
        await page.route('https://air-quality-api.open-meteo.com/**', async route => {
            requests++;
            const url = new URL(route.request().url());
            const now = await page.evaluate(() => (window as unknown as AirWindow).airClock);
            const body = airQualityFixture({ now, latitude: Number(url.searchParams.get('latitude')), longitude: Number(url.searchParams.get('longitude')) });
            // Equal readings, so only the time can be what is announced.
            body.hourly.us_aqi.fill(35);
            body.hourly.pm2_5.fill(10);
            await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await context.route('/peak.aspx', HTML);
        await context.open('/peak.aspx?pid=2296');
        await page.evaluate(() => {
            const native = document.querySelector<HTMLTableElement>('table.gray[align="right"]')!;
            native.style.width = 'min(760px, 100%)';
            native.style.float = 'none';
            document.body.replaceChildren(native);
            const row = native.tBodies[0]!.insertRow(), cell = row.insertCell();
            cell.colSpan = 2;
            cell.innerHTML = '<section id="bpb-peak-weather" data-bpb-card="weather"><h2>Summit weather</h2></section>';
            document.body.insertAdjacentHTML('beforeend', '<p id="after-weather">Following native content</p>');
        });
        await page.addScriptTag({ content: await bundleFixtureScript(SCRIPT) });
        await page.evaluate(point => (window as unknown as AirWindow).mountAirQuality(point), scenario.point);
        await page.waitForFunction(() => document.querySelector<HTMLTableElement>('.bpb-air-table')?.tBodies[0]!.rows.length === 2
            && document.querySelector('#bpb-peak-weather-air')?.getAttribute('aria-busy') === 'false');

        await page.locator('.bpb-air-hours').focus();
        await page.keyboard.press('ArrowRight');
        const live = await page.locator('.bpb-air-readout').evaluate(node => ({ atomic: node.getAttribute('aria-atomic'),
            live: node.getAttribute('aria-live'), time: node.querySelector('.bpb-air-time')?.textContent }));
        assert.deepEqual([live.atomic, live.live], ['true', 'polite']);
        assert.match(live.time!, scenario.next);
        const zones = page.locator('.bpb-air-table .bpb-weather-hour-zone:not([data-sizing-only])');
        const labels = await zones.allTextContents();
        assert.ok(labels.every(label => label.length <= 6), `timezone headers overflow compact columns: ${labels}`);

        const start = scenario.now - HOUR / 2, selected = start + 6 * HOUR;
        const refresh = page.locator('[aria-label="Refresh air quality"]');
        await refresh.scrollIntoViewIfNeeded();
        await page.evaluate(timestamp => {
            document.querySelector<HTMLElement>(`th[data-air-time="${timestamp}"]`)!.click();
            document.querySelector<HTMLElement>('.bpb-air-hours')!.scrollLeft = 347;
        }, selected);
        const before = await measure(page);
        await refresh.focus();
        await page.evaluate(step => { (window as unknown as AirWindow).airClock += step; }, HOUR);
        await page.keyboard.press('Enter');
        await page.waitForFunction(first => document.querySelector<HTMLTableElement>('.bpb-air-table')!.tHead!.rows[1]!.cells[1]!.dataset.airTime === String(first)
            && document.querySelector('#bpb-peak-weather-air')!.getAttribute('aria-busy') === 'false', start + HOUR);
        const after = await measure(page);
        assert.equal(after.first, before.first, 'the first visible hour changes on refresh');
        assert.equal(after.selected, String(selected));
        for (const key of ['offset', 'height', 'button', 'following', 'scroll'] as const)
            assert.ok(Math.abs(after[key] - before[key]) <= 1, `refresh moved ${key}: ${JSON.stringify({ before, after })}`);
        assert.equal(await zones.count(), 0, 'headers after the change no longer need timezone labels');
        assert.equal(requests, 2);
        await page.evaluate(() => (window as unknown as AirWindow).airView.dispose());
    },
});

export default defineDomSuite({ name: 'air quality refresh',
    cases: SCENARIOS.flatMap(scenario => [1000, 390].map(width => refreshCase(scenario, width))) });
