/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { FixtureDom, browserWindow, builtBundle } from '../helpers/fixture-dom.mts';
import { createMapStats, type MapStatsReading, type StatsBox } from '../../src/maps/map-stats.ts';

const css = await builtBundle('css/map-layers.css');
const box = (left: number, top: number, right: number, bottom: number): StatsBox => ({ left, top, right, bottom });
function setup(area = box(0, 0, 800, 600)) {
    const dom = new FixtureDom(`<!doctype html><html><head><style>${css}</style></head><body><button id="before">Search</button></body></html>`, { url: 'https://www.peakbagger.com/Peak.aspx?pid=1' });
    const win = browserWindow(dom.window), doc = win.document;
    const make = (name: string, bounds: StatsBox) => {
        const map = doc.createElement('div'); map.id = name; map.tabIndex = 0; doc.body.append(map);
        const own = { zoom: 12, obstacles: [] as StatsBox[], cover: null as StatsBox | null, area: bounds as StatsBox | null, reads: 0, watched: 0, updates: new Set<() => void>() };
        const stats = createMapStats({ window: win, host: () => doc.body,
            read: (): MapStatsReading => { own.reads++; return { renderer: 'Leaflet', zoom: own.zoom, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top,
                slope: { source: 'aws', enabled: true, opacity: 60, covered: true, status: {} } }; },
            area: () => own.area, obstacles: () => own.obstacles, cover: () => own.cover,
            watch(update) { own.watched++; own.updates.add(update); return () => { own.watched--; own.updates.delete(update); }; },
            focusMap: () => map.focus(), isMap: target => target.dataset.map === 'old' });
        const part = (selector: string) => stats.element.querySelector<HTMLElement>(selector)!;
        return { map, own, stats, toggle: () => part('[aria-expanded]'), shut: () => part('[aria-label="Close stats"]'), zoom: () => part('strong').textContent, body: () => part('.bpb-map-stats-body') };
    };
    const frame = () => new Promise<void>(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));
    const press = (target: Element, key: string) => {
        const event = new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); target.dispatchEvent(event); return event;
    };
    return { win, doc, make, frame, press, main: make('map', area), close: () => dom.window.close() };
}

test('Stats reads once on opening, then at most once per frame, and stops with its last listener', async () => {
    const env = setup(), { main } = env;
    try {
        assert.equal(main.own.reads, 0); assert.equal(main.own.watched, 0);
        main.stats.open(); assert.equal(main.zoom(), '12.00'); assert.equal(main.own.watched, 1);
        const after = main.own.reads;
        for (let step = 1; step <= 20; step++) { main.own.zoom = 12 + step / 10; for (const update of main.own.updates) update(); }
        assert.equal(main.own.reads, after); await env.frame();
        assert.equal(main.own.reads, after + 1); assert.equal(main.zoom(), '14.00');
        const update = [...main.own.updates][0]; update(); main.stats.close();
        assert.equal(main.own.watched, 0); assert.equal(main.stats.element.isConnected, false);
        const closed = main.own.reads; update(); await env.frame(); assert.equal(main.own.reads, closed, 'a late update is ignored');
    } finally { env.close(); }
});

test('two maps keep their own Stats, zoom, compact state and Escape', async () => {
    const env = setup(box(0, 0, 500, 600)), { main } = env, other = env.make('other', box(500, 0, 1000, 600));
    try {
        other.own.zoom = 8; main.stats.open(); other.stats.open();
        assert.deepEqual([main.zoom(), other.zoom()], ['12.00', '8.00']);
        assert.notEqual(main.body().id, other.body().id);
        other.toggle().click(); assert.equal(other.body().hidden, true); assert.equal(main.body().hidden, false);
        assert.equal(env.press(main.stats.element, 'Escape').defaultPrevented, true);
        assert.equal(main.stats.isOpen(), false); assert.equal(other.stats.isOpen(), true);
        main.stats.dispose(); assert.equal(other.stats.element.isConnected, true); assert.equal(other.own.watched, 1);
        main.stats.open(); assert.equal(main.stats.isOpen(), false, 'a disposed map cannot reopen Stats');
    } finally { env.close(); }
});

test('the header stays put while values and size change, and moves only off a control it would cover', () => {
    const env = setup(), { main } = env;
    const at = () => { const rect = main.stats.element.getBoundingClientRect(); return { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom) }; };
    try {
        main.stats.open(); const first = at(), chevron = main.toggle().getBoundingClientRect();
        assert.equal(first.right, 792); assert.equal(first.top, 8);
        main.own.zoom = 16.25; main.stats.rebind();
        assert.equal(main.toggle().getBoundingClientRect().left, chevron.left);
        main.toggle().click(); assert.equal(main.toggle().getBoundingClientRect().right, chevron.right); assert.equal(main.toggle().getBoundingClientRect().top, chevron.top);
        assert.equal(main.toggle().getAttribute('aria-label'), 'Expand stats'); main.toggle().click(); assert.deepEqual(at(), first);
        main.own.obstacles = [box(600, 0, 800, 60)]; main.stats.place(); assert.ok(at().top >= 60 && at().right === 792);
        main.own.cover = box(500, 100, 700, 300); main.stats.place(); assert.equal(main.stats.element.style.visibility, 'hidden', 'a point panel wins where they overlap');
        main.own.cover = null; main.stats.place(); assert.equal(main.stats.element.style.visibility, '');
        main.own.area = null; main.stats.place(); assert.equal(main.stats.element.hidden, true); assert.equal(main.stats.box(), null);
        main.own.area = box(0, 0, 800, 600); main.stats.place(); assert.equal(main.stats.element.hidden, false, 'Stats returns with its map');
    } finally { env.close(); }
});

test('the panel lands on its map when the page is scrolled or its body is positioned', () => {
    const env = setup(), { main } = env, at = () => { const rect = main.stats.element.getBoundingClientRect(); return [Math.round(rect.right), Math.round(rect.top)]; };
    try {
        env.doc.body.style.cssText = 'margin: 18px; min-height: 3000px'; main.stats.open(); assert.deepEqual(at(), [792, 8]);
        env.doc.body.style.position = 'relative'; main.stats.place(); assert.deepEqual(at(), [792, 8]);
        env.win.scrollTo(0, 500); main.stats.place(); assert.deepEqual(at(), [792, 8]);
    } finally { env.close(); }
});

test('a small map starts compact and a deliberate expansion scrolls inside it', () => {
    const env = setup(box(0, 0, 320, 160)), { main } = env;
    try {
        main.stats.open(); assert.equal(main.body().hidden, true); assert.equal(main.toggle().getAttribute('aria-expanded'), 'false');
        main.toggle().click(); const rect = main.stats.element.getBoundingClientRect(), head = main.toggle().getBoundingClientRect();
        assert.ok(rect.top >= 0 && rect.bottom <= 160 && rect.left >= 0 && rect.right <= 320, JSON.stringify(rect));
        assert.ok(head.top >= rect.top && head.bottom <= rect.bottom, 'the header stays visible');
        assert.ok(main.body().scrollHeight > main.body().clientHeight, `${main.body().scrollHeight} in ${main.body().clientHeight}`);
        main.body().scrollTop = 20; main.stats.place(); assert.equal(main.body().scrollTop, 20, 'placing the panel keeps the reading position');
    } finally { env.close(); }
});

test('after a 2D/3D switch focus returns to the current map, not the one Stats opened from', () => {
    const env = setup(), { main } = env, old = env.doc.createElement('div'); old.tabIndex = 0; old.dataset.map = 'old'; env.doc.body.append(old);
    try {
        main.stats.open({ focus: true, returnTo: old }); main.stats.rebind(); main.shut().click();
        assert.equal(env.doc.activeElement, main.map);
    } finally { env.close(); }
});

test('focus enters on keyboard activation and returns to the control that opened Stats', () => {
    const env = setup(), { main, doc } = env, search = doc.getElementById('before')!;
    try {
        search.focus(); main.stats.open(); assert.equal(doc.activeElement, search, 'a pointer activation leaves focus alone'); main.stats.close();
        assert.equal(doc.activeElement, search);
        main.stats.open({ focus: true, returnTo: search }); assert.equal(doc.activeElement, main.toggle());
        main.shut().click(); assert.equal(doc.activeElement, search);
        main.stats.open({ focus: true, returnTo: search }); search.remove(); main.shut().click(); assert.equal(doc.activeElement, main.map, 'a removed invoker falls back to the map');
        main.stats.open({ focus: true });
        const claimed = new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); claimed.preventDefault();
        assert.equal(main.stats.escape(claimed), false); assert.equal(main.stats.isOpen(), true, 'a nearer layer already used this press');
        assert.equal(main.stats.element.getAttribute('aria-live'), null); assert.equal(main.stats.element.querySelector('[aria-live], [role="status"]'), null);
    } finally { env.close(); }
});
