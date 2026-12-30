// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureDom, browserWindow } from '../helpers/fixture-dom.mts';
import { rect } from '../helpers/page-types.mts';
import { createMapLocationMenu, readMapPoint } from '../../src/maps/map-location-menu.ts';
import { paintPointActions } from '../../src/maps/map-point-actions.ts';
import { bindMapLocationMenu } from '../../src/maps/peak-weather-map.ts';
import { registerLayerInspection, type AvalancheLookup } from '../../src/maps/map-layer-inspection.ts';
import type { ForecastReading } from '../../src/avalanche/forecast-reading.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';

const flush = () => new Promise(resolve => setImmediate(resolve));
function setup() {
    const dom = new FixtureDom('<!doctype html><html><head></head><body><iframe id="Gmap"></iframe><div id="map" tabindex="0"></div></body></html>', {
        url: 'https://www.peakbagger.com/Peak.aspx?pid=1',
    });
    const win = dom.window, target = win.document.getElementById('map');
    const calls: { point: unknown; signal: AbortSignal; resolve: (value: number | null) => void; reject: (error: unknown) => void }[] = [];
    const messages: Record<string, unknown>[] = [];
    win.postMessage = data => messages.push(data);
    target.getBoundingClientRect = () => rect({ left: 20, top: 20, right: 650, bottom: 450, width: 630, height: 430 });
    const menu = createMapLocationMenu({ window: browserWindow(win), client: {
        lookup(point, { signal }) { return new Promise((resolve, reject) => calls.push({ point, signal, resolve, reject })); }, clear() {},
    } });
    const node = win.document.getElementById('bpb-peak-weather-menu');
    const show = (extra = {}) => menu.show({ latitude: 46.8, longitude: -121.7, x: 50, y: 60, ...extra }, target);
    return { dom, win, target, menu, node, calls, messages, show, close() { menu.dispose(); win.close(); } };
}

test('read-only elevation and coordinates work without weather; stale results and dismissed lookups cannot repaint', async () => {
    const env = setup();
    try {
        env.show(); assert.equal(env.node.hidden, false);
        assert.equal(env.node.querySelector('button').hidden, true);
        assert.equal(env.node.querySelector('.bpb-weather-menu-coordinates').textContent, '46.8000, -121.7000');
        env.show({ latitude: 40 }); assert.equal(env.calls[0].signal.aborted, true);
        env.calls[0].resolve(999); await flush(); assert.equal(env.node.dataset.state, 'loading');
        env.calls[1].resolve(-430); await flush(); assert.equal(env.node.dataset.state, 'ready');
        assert.match(env.node.querySelector('.bpb-map-location-value').textContent, /−?1,411|-1,411/);
        env.menu.setUnits({ units: 'metric' }); assert.match(env.node.querySelector('.bpb-map-location-value').textContent, /-430 m/);
        env.show(); env.menu.close(); assert.equal(env.calls[2].signal.aborted, true);
        env.calls[2].resolve(0); await flush(); assert.equal(env.node.hidden, true);
    } finally { env.close(); }
});

test('no data, timeouts and rate limits stay explicit; sizing reservations are hidden and noninteractive', async () => {
    const env = setup();
    try {
        for (const result of [null, new Error('timeout'), Object.assign(new Error('limited'), { code: 'rate-limit' })]) {
            env.show(); const call = env.calls.at(-1)!;
            if (result instanceof Error) call.reject(result); else call.resolve(result);
            await flush(); assert.notEqual(env.node.dataset.state, 'ready');
            assert.match(env.node.querySelector('.bpb-map-location-value').textContent, /unavailable/i);
        }
        assert.ok(env.node.querySelectorAll('[data-sizing-text][aria-hidden="true"]').length >= 5);
        assert.equal(env.node.querySelectorAll('[data-sizing-text] :is(button,a,input)').length, 0);
        env.node.dispatchEvent(new env.win.Event('scroll')); assert.equal(env.node.hidden, false, 'a short viewport may scroll the menu');
        env.win.dispatchEvent(new env.win.Event('scroll')); assert.equal(env.node.hidden, true, 'page scrolling dismisses the menu');
        env.show(); env.calls.at(-1)!.resolve(0); await flush(); assert.match(env.node.querySelector('.bpb-map-location-value').textContent, /≈ 0 ft/);
    } finally { env.close(); }
});

test('the sole forecast action respects card availability, cooldown, pointer and keyboard dismissal', async () => {
    const env = setup();
    try {
        const card = env.win.document.createElement('section'); card.id = 'bpb-peak-weather'; card.dataset.bpbMapWeather = 'limited'; env.win.document.body.append(card);
        const action = env.node.querySelector('button');
        env.show(); assert.equal(action.hidden, false); assert.equal(action.disabled, true);
        action.click(); assert.equal(env.messages.length, 0);
        card.dataset.bpbMapWeather = 'ready'; env.win.document.dispatchEvent(new env.win.Event('bpb-map-weather-change'));
        assert.equal(action.disabled, false); assert.equal(env.win.document.activeElement, action);
        action.click(); assert.equal(env.node.hidden, true); assert.equal(env.messages[0].type, 'select');
        assert.equal(env.messages[0].latitude, 46.8);
        for (const key of ['Escape', 'Tab']) {
            env.show(); const event = new env.win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            env.node.dispatchEvent(event); assert.equal(event.defaultPrevented, true); assert.equal(env.node.hidden, true);
            assert.equal(env.win.document.activeElement, env.target);
        }
        card.hidden = true; env.show(); assert.equal(action.hidden, true);
    } finally { env.close(); }
});

test('Stats is last in the menu, shows the zoom before any reading and stays reachable by keyboard', async () => {
    const env = setup(), doc = env.win.document, asked: { focus: boolean; returnTo: HTMLElement | null }[] = [];
    let label = 'Zoom 16.25', open = false, changes = 0;
    const menu = createMapLocationMenu({ window: browserWindow(env.win), client: { lookup: () => new Promise(() => {}), clear() {} }, stats: {
        label: () => label, isOpen: () => open, open(how) { open = true; asked.push(how); }, close() { open = false; }, menuChanged() { changes++; },
    } });
    const node = [...doc.querySelectorAll('#bpb-peak-weather-menu')].at(-1)!, stats = node.querySelector<HTMLButtonElement>('.bpb-map-location-stats')!;
    const show = () => menu.show({ latitude: 46.8, longitude: -121.7, x: 50, y: 60, keyboard: true }, env.target);
    const press = (key: string, extra = {}) => node.dispatchEvent(new env.win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
    try {
        show(); assert.equal(node.dataset.state, 'loading'); assert.equal(node.lastElementChild, stats);
        assert.equal(stats.getAttribute('aria-label'), 'Stats for nerds'); assert.equal(stats.getAttribute('aria-pressed'), 'false');
        assert.equal(doc.getElementById(stats.getAttribute('aria-describedby')!)!.textContent, 'Zoom 16.25');
        label = 'Zoom 15.00'; menu.refreshStats(); assert.match(stats.textContent!, /Zoom 15\.00/);
        press('Tab'); assert.equal(doc.activeElement, stats, 'Tab reaches Stats without weather');
        const card = doc.createElement('section'); card.id = 'bpb-peak-weather'; card.dataset.bpbMapWeather = 'ready'; doc.body.append(card);
        const weather = node.querySelector<HTMLButtonElement>('.bpb-map-location-weather')!;
        for (const state of ['ready', 'limited', 'ready']) {
            card.dataset.bpbMapWeather = state; doc.dispatchEvent(new env.win.Event('bpb-map-weather-change'));
            assert.equal(doc.activeElement, stats, `weather ${state} leaves focus on Stats`);
        }
        press('Tab', { shiftKey: true }); assert.equal(doc.activeElement, weather);
        press('ArrowDown'); assert.equal(doc.activeElement, stats); press('ArrowDown'); assert.equal(doc.activeElement, weather);
        press('End'); assert.equal(doc.activeElement, stats); press('Home'); assert.equal(doc.activeElement, weather); press('ArrowUp'); assert.equal(doc.activeElement, stats);
        press('Tab'); assert.equal(node.hidden, true); assert.equal(doc.activeElement, env.target, 'Tab leaves past the last button');
        show(); assert.equal(doc.activeElement, weather); press('Tab', { shiftKey: true }); assert.equal(node.hidden, true, 'Shift+Tab leaves before the first');
        show(); stats.click(); assert.equal(node.hidden, true); assert.deepEqual(asked, [{ focus: true, returnTo: env.target }]);
        show(); assert.equal(stats.getAttribute('aria-pressed'), 'true'); stats.click(); assert.equal(open, false); assert.equal(asked.length, 1);
        assert.equal(changes, 8, 'every opening and closing reports once');
        assert.equal(env.messages.length, 0);
    } finally { menu.dispose(); env.close(); }
});

test('invalid and out-of-map points neither display nor fetch', () => {
    const env = setup();
    try {
        for (const extra of [{ latitude: 91 }, { longitude: NaN }, { x: 0 }, { y: Infinity }]) env.show(extra);
        assert.equal(env.node.hidden, true); assert.equal(env.calls.length, 0);
        assert.equal(readMapPoint({ latitude: '1', longitude: 1, x: 1, y: 1 }), null);
    } finally { env.close(); }
});

test('native map binding scopes trusted projection, normalizes longitude, preserves controls and detaches', () => {
    const env = setup(), doc = env.win.document, handlers = new Map(), original = doc.addEventListener.bind(doc);
    type Handler = (event: Record<string, unknown>) => void;
    doc.addEventListener = ((type: string, handler: Handler, options?: AddEventListenerOptions) => { handlers.set(type, handler); original(type, handler as unknown as EventListener, options); }) as typeof doc.addEventListener;
    let projected = 0, shown: { latitude: number; longitude: number; keyboard?: boolean } | undefined;
    const unbind = bindMapLocationMenu({ ownerWindow: env.win, map: {
        getContainer: () => env.target, getCenter: () => ({ lat: 40, lng: 0 }),
        mouseEventToLatLng: () => { projected++; return { lat: 46.8, lng: 238.3 }; },
    }, menu: { close() {}, show: (data: typeof shown) => { shown = data; } } });
    try {
        const event = { target: env.target, isTrusted: true, button: 2, clientX: 30, clientY: 40, preventDefault() {}, stopPropagation() {} };
        handlers.get('contextmenu')!({ ...event, isTrusted: false }); assert.equal(projected, 0);
        handlers.get('contextmenu')!(event); assert.equal(projected, 1); assert.ok(Math.abs(shown!.longitude + 121.7) < 1e-8);
        const button = doc.createElement('button'); env.target.append(button);
        handlers.get('contextmenu')!({ ...event, target: button }); assert.equal(projected, 1);
        handlers.get('contextmenu')!({ ...event, button: 0, clientX: 0, clientY: 0 }); assert.equal(shown!.latitude, 40);
        handlers.get('keydown')!({ ...event, key: 'F10', shiftKey: true });
        assert.equal(shown!.keyboard, true); assert.equal(shown!.latitude, 40);
    } finally { unbind(); env.close(); }
});

const zoneLink = (name: string, detail = '3 Considerable · until 6 PM', source = 'Avalanche Canada') => ({ title: 'Avalanche forecast', name, detail, source, color: '#ff9933', href: `https://avalanche.ca/en/forecasts/${name.toLowerCase()}` });

function forecastMenu(env: ReturnType<typeof setup>, peek: AvalancheLookup['peek'], read: AvalancheLookup['read'] = () => new Promise(() => {})) {
    const doc = env.win.document, state = Schema.mapOverlayState({ avalanche: { enabled: true } });
    const unregister = registerLayerInspection(doc as unknown as Document, { at: () => ({ state, landTypes: [], carriers: [], statuses: {}, zoom: 5, coverage: {}, avalanche: { peek, read } }) });
    env.show({ keyboard: true });
    return { doc, state, unregister, links: () => [...env.node.querySelectorAll<HTMLAnchorElement>('.bpb-map-location-link')],
        press: (key: string, extra = {}) => env.node.dispatchEvent(new env.win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })) };
}
test('a loaded forecast is the first, focused action and opens the issuer safely, at any zoom', () => {
    const env = setup(), menu = forecastMenu(env, () => ({ links: [zoneLink('Garibaldi'), zoneLink('Chilkat', 'No rating', 'Alaska Avalanche Center')], message: '' }));
    try {
        const [first, second] = menu.links();
        assert.equal(menu.doc.activeElement, first); assert.equal(first.href, 'https://avalanche.ca/en/forecasts/garibaldi');
        assert.equal(first.target, '_blank'); assert.equal(first.rel, 'noopener noreferrer');
        assert.equal(first.getAttribute('aria-label'), 'Avalanche forecast: Garibaldi, 3 Considerable · until 6 PM, Avalanche Canada. Opens in a new tab.');
        assert.match(second.textContent!, /Chilkat.*No rating/, 'overlapping zones are both offered');
        assert.equal(env.node.querySelector('.bpb-map-location-layers')!.hidden, true, 'no empty reading list');
        menu.press('ArrowDown'); assert.equal(menu.doc.activeElement, second); menu.press('Home'); assert.equal(menu.doc.activeElement, first);
        menu.press('Tab'); menu.press('Tab'); assert.equal(env.node.hidden, true, 'Tab leaves after the last action');
    } finally { menu.unregister(); env.close(); }
});
test('a forecast still loading holds its space, then takes focus only if the menu still has it', async () => {
    const env = setup(); let answer: (value: ForecastReading) => void = () => {};
    const menu = forecastMenu(env, () => null, () => new Promise(resolve => { answer = resolve; }));
    try {
        assert.match(env.node.textContent!, /Loading avalanche forecast…/); assert.equal(menu.links().length, 0);
        await flush(); answer({ links: [zoneLink('Garibaldi')], message: '' }); await flush();
        assert.equal(menu.doc.activeElement, menu.links()[0]);
        const stale = answer; env.menu.close(); env.show(); await flush(); stale({ links: [zoneLink('Old')], message: '' }); await flush();
        assert.equal(menu.links().length, 0, 'an answer for a closed menu is dropped');
    } finally { menu.unregister(); env.close(); }
});
test('outside every zone the menu says so without a link, and an off layer adds nothing', () => {
    const env = setup(), menu = forecastMenu(env, () => ({ links: [], message: 'No avalanche forecast zone here' }));
    try {
        assert.match(env.node.textContent!, /No avalanche forecast zone here/); assert.equal(menu.links().length, 0);
        menu.state.avalanche.enabled = false; env.show();
        assert.equal(env.node.querySelector('.bpb-map-location-actions')!.hidden, true); assert.doesNotMatch(env.node.textContent!, /avalanche/i);
    } finally { menu.unregister(); env.close(); }
});
test('a forecast that changes while a link has focus keeps that link focused', () => {
    const env = setup();
    try {
        const doc = env.win.document, host = doc.createElement('div'); doc.body.append(host);
        const paint = (names: string[], detail: string) => paintPointActions(host as unknown as HTMLElement, 'Avalanche forecasts', { value: '', detail: '', links: names.map(name => ({ title: 'Avalanche forecast', name, detail, href: `https://${name}.test/` })) });
        const focused = () => (doc.activeElement as unknown as HTMLAnchorElement).href;
        paint(['west', 'east'], '3 Considerable'); assert.notEqual(focused(), 'https://west.test/', 'painting takes no focus');
        host.querySelectorAll<HTMLAnchorElement>('a')[1].focus();
        const [, east] = host.querySelectorAll('a'); paint(['west', 'east'], '3 Considerable'); assert.equal(host.querySelectorAll('a')[1], east, 'the same answer keeps the pressed link');
        paint(['west', 'east'], 'Forecast expired'); assert.equal(focused(), 'https://east.test/');
        paint(['west', 'new'], '2 Moderate'); assert.equal(focused(), 'https://new.test/'); paint(['west'], '2 Moderate'); assert.equal(focused(), 'https://west.test/');
    } finally { env.close(); }
});
