/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/* global document, window, Image */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { box as area, canadianFixture, currentUSFixture, usCollection } from '../test/helpers/avalanche-fixture.mts';
import { waitForCondition } from './browser-verification-fixtures.mts';
import type { VerifyWildfiresOptions } from './verify-wildfires.mts';

// Boxes around Garibaldi: two neighbors that overlap, and one without a rating.
const hour = () => Math.ceil((Date.now() + 12 * 3600000) / 3600000) * 3600000; // bulletins end on the hour
const zones = () => canadianFixture([
    { id: 'west', title: 'Brandywine-Garibaldi-Homathko-Spearhead-Tantalus and Neighboring Ranges', box: [-124.2, 49.3, -122.9, 50.4] },
    { id: 'east', title: 'Duffey', box: [-123.1, 49.3, -121.8, 50.4], ratings: ['high', 'considerable', 'moderate'] },
    { id: 'north', title: 'Chilcotin', box: [-124.2, 50.4, -121.8, 51.2], ratings: ['norating', 'norating', 'norating'], owner: 'Parks Canada' },
].map(zone => ({ ...zone, validUntil: hour() })));
const usZones = () => usCollection(
    currentUSFixture({ name: 'West Slopes South', danger_level: 2 }, 1, area(-122.2, 46.3, -121.4, 47.3), hour()),
    currentUSFixture({ name: 'Mt Hood', danger_level: -1, start_date: null, end_date: null }, 2, area(-122, 45, -121.3, 45.7)));
export const avalancheReply = (name: string, mode: string) => ({ status: mode === 'avalanche-error' || mode === 'avalanche-us-error' && name === 'map-layer' ? 503 : 200, headers: {}, body: JSON.stringify(name === 'map-layer' ? usZones() : zones()[name as 'areas'] ?? {}) });

interface MapWindow {
    mapsPlaceholder: { getPane(name: string): HTMLElement | undefined; hasLayer(layer: unknown): boolean; setView(center: number[], zoom: number, options: object): void;
        latLngToContainerPoint(point: number[]): { x: number; y: number } };
    nativeLayers: unknown[]; getComputedStyle: typeof getComputedStyle; document: Document;
}

type Options = Omit<VerifyWildfiresOptions, 'evaluateTerrain'> & { networkErrors: string[] };
export async function verifyAvalancheLayer({ origin, evaluate, navigate, click, clickPoint, press, resize, setZoom, setSettings, wait, setMode, release, heldCount, evidence, networkErrors, screenshotPage, firefoxMode }: Options) {
    const output = process.env.BPB_VERIFY_AVALANCHE_SCREENSHOT_DIR || '/tmp/bpb-avalanche-visual', engine = firefoxMode ? 'firefox' : 'chrome';
    await mkdir(output, { recursive: true });
    const requests = () => evidence.filter(request => String(request.host).startsWith('api.avalanche.')).length;
    const settings = (theme: string) => setSettings({ theme, enable3dMap: true, showSunMoon: false, showWeather: false, showSnotel: false });
    const expanded = () => evaluate(() => document.querySelector('.bpb-layers-trigger')!.getAttribute('aria-expanded') === 'true');
    const panel = async (open: boolean) => { if (await expanded() !== open) await click('.bpb-layers-trigger'); };
    // Closing Overlays collapses every section, as it does for each layer.
    const detail = async () => { await panel(true); if (await evaluate(() => document.querySelector<HTMLElement>('[data-overlay="avalanche"]')!.hidden)) await click('[data-layer="avalanche"] .bpb-layers-disclosure'); };
    const settled = (status = '') => waitForCondition(() => evaluate(() => document.querySelector<HTMLElement>('[data-layer="avalanche"]')!.dataset.status), { description: `avalanche status "${status}"`, timeoutMs: 10000, isReady: value => value === status });
    const amount = () => evaluate(() => document.querySelector('[data-layer="avalanche"] .bpb-layers-value-number')!.textContent);
    const center = () => evaluate(() => document.getElementById('Gmap')!.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
    const view = (at: number[], zoom: number) => evaluate(({ at: target, zoom: level }) => { ((document.getElementById('Gmap') as HTMLIFrameElement).contentWindow as unknown as MapWindow).mapsPlaceholder.setView(target, level, { animate: false }); }, { at, zoom });
    const paths = () => evaluate(() => {
        const w = (document.getElementById('Gmap') as HTMLIFrameElement).contentWindow as unknown as MapWindow, pane = w.mapsPlaceholder.getPane('bpb-avalanche');
        return [...pane?.querySelectorAll('path') ?? []].map(node => ({ fill: node.getAttribute('fill'), fillOpacity: Number(node.getAttribute('fill-opacity')), stroke: node.getAttribute('stroke'), width: Number(node.getAttribute('stroke-width')) }));
    });
    const rightClick = async (at: number[]) => {
        const point = await evaluate(target => {
            const frame = document.getElementById('Gmap') as HTMLIFrameElement, w = frame.contentWindow as unknown as MapWindow, box = frame.getBoundingClientRect(), p = w.mapsPlaceholder.latLngToContainerPoint(target);
            const hit = w.document.elementFromPoint(p.x, p.y);
            return { x: box.x + p.x, y: box.y + p.y, exposed: document.elementFromPoint(box.x + p.x, box.y + p.y) === frame, blocked: !!hit?.closest('.leaflet-bpb-avalanche-pane, .bpb-avalanche') || hit?.tagName === 'path' };
        }, at);
        assert.equal(point.exposed, true, `map point is reachable: ${JSON.stringify(point)}`); assert.equal(point.blocked, false, 'zones take no pointer events');
        await clickPoint(point.x, point.y, 'right');
        await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, 'location menu');
    };
    const menu = () => evaluate(() => {
        const node = document.getElementById('bpb-peak-weather-menu')!, box = node.getBoundingClientRect();
        return { text: node.textContent ?? '', height: box.height, inside: box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight,
            fits: node.scrollWidth <= node.clientWidth, links: [...node.querySelectorAll<HTMLAnchorElement>('.bpb-map-location-link')].map(link => ({ href: link.href, target: link.target, rel: link.rel, text: link.textContent, focused: document.activeElement === link, height: link.getBoundingClientRect().height })) };
    });
    const escape = () => press(firefoxMode ? '\uE00C' : 'Escape');
    const orange = async (label: string, bright = 200, contrast = 45) => {
        const file = path.join(output, `${engine}-${label}.png`); await screenshotPage(file);
        return evaluate(async ({ encoded, red, spread }) => {
            const img = new Image(); img.src = `data:image/png;base64,${encoded}`; await img.decode();
            const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height; const c = canvas.getContext('2d')!; c.drawImage(img, 0, 0);
            const { data } = c.getImageData(0, 0, img.width, img.height); let warm = 0;
            // The fixture map is a flat gray-green; only a warm rating makes red lead blue by this much.
            for (let i = 0; i < data.length; i += 4) if (data[i] - data[i + 2] > spread && data[i] > red) warm++;
            return warm;
        }, { encoded: (await readFile(file)).toString('base64'), red: bright, spread: contrast });
    };
    const box = '[data-layer="avalanche"] input', said = () => evaluate(() => ['.bpb-layers-place p', '.bpb-layers-feedback > span'].map(part => document.querySelector(`[data-overlay="avalanche"] ${part}`)!.textContent).filter(Boolean).join(' '));

    await settings('light'); await resize(1440, 1100);
    await navigate(`${origin}/peak.aspx?pid=2296&week-weather=map-first`);
    await wait(() => !!document.querySelector('[data-layer="avalanche"] input') && !document.querySelector<HTMLElement>('.bpb-map-layers')!.hidden, 'avalanche control');
    await center(); await view([49.85, -123], 8); await panel(false);
    const unpainted = await orange('off'); assert.equal(requests(), 0, 'an off layer requests nothing');

    // First load: held open, so the menu's reserved space can be measured.
    await panel(true); setMode('avalanche-loading'); await click(box); await settled('loading');
    await waitForCondition(() => heldCount() === 4, { description: 'four held forecast responses', timeoutMs: 10000 });
    await panel(false); await rightClick([49.85, -123.6]); const loading = await menu();
    assert.match(loading.text, /Loading avalanche forecast…/);
    setMode('complete'); release(); await wait(() => !!document.querySelector('.bpb-map-location-link'), 'late forecast link');
    const late = await menu(); assert.equal(late.links[0].focused, true, 'a late link takes focus from the waiting menu');
    assert.ok(Math.abs(late.height - loading.height) <= 1, `a two-line zone fills the reserved space: ${loading.height} → ${late.height}`); await escape();
    await rightClick([49.85, -122.3]); const loaded = await menu();
    assert.equal(loaded.links[0].href, 'https://avalanche.ca/en/forecasts/east-report_east'); assert.match(loaded.links[0].text!, /Duffey4\sHigh · until .+Avalanche Canada$/); await escape();

    assert.equal(requests(), 4); assert.equal(await amount(), '2 Moderate', 'the peak is rated while the map shows Garibaldi');
    const drawn = await waitForCondition(paths, { description: 'both countries drawn', timeoutMs: 10000, isReady: value => value.length === 5 });
    assert.deepEqual(drawn.map(zone => zone.fill), ['#ff9933', '#ed1c24', '#888888', '#f4e500', '#888888']);
    assert.equal(await evaluate(() => {
        const w = (document.getElementById('Gmap') as HTMLIFrameElement).contentWindow as unknown as MapWindow, map = w.mapsPlaceholder, z = (name: string) => Number(w.getComputedStyle(map.getPane(name)!).zIndex);
        return w.nativeLayers.every(layer => map.hasLayer(layer)) && z('bpb-avalanche') > z('tilePane') && z('bpb-avalanche') < z('overlayPane');
    }), true, 'zones sit between the basemap and unchanged native vectors');
    const painted = await orange('on'); assert.ok(painted > unpainted + 20000, `zones change pixels: ${unpainted} → ${painted}`);

    await rightClick([49.85, -123]); const both = await menu();
    assert.deepEqual(both.links.map(link => link.href.split('/').at(-1)), ['west-report_west', 'east-report_east'], 'overlapping zones are both offered');
    assert.ok(both.links.every(link => link.target === '_blank' && link.rel === 'noopener noreferrer')); await escape();
    await rightClick([50.47, -123.5]); assert.match((await menu()).text, /ChilcotinNo ratingParks Canada/); await escape();
    await view([53, -117], 8); await rightClick([53, -117]); assert.match((await menu()).text, /No avalanche forecast zone here/); await escape();
    await view([46.85, -121.76], 10); await rightClick([46.9, -121.6]); const us = await menu();
    assert.equal(us.links[0].href, 'https://nwac.us/forecasts/avalanche/stevens-pass'); assert.match(us.links[0].text!, /West Slopes South2\sModerate · until .+Northwest Avalanche Center$/); assert.equal(await amount(), '2 Moderate');
    await screenshotPage(path.join(output, `${engine}-us-menu.png`)); await escape();
    assert.equal(requests(), 4, 'moving and right-clicking request nothing');

    // Slope angle owns the fill where it draws.
    await view([49.85, -122.3], 12); assert.ok(Math.abs((await paths())[1].fillOpacity - .2) < .001, 'fill recedes at terrain zooms');
    await panel(true); await click('[data-layer="slope"] input');
    await waitForCondition(paths, { description: 'outline-only zones', timeoutMs: 10000, isReady: value => value[1]?.fillOpacity === 0 && value[1].stroke === '#ed1c24' && value[1].width === 3 });
    await screenshotPage(path.join(output, `${engine}-slope.png`)); await click('[data-layer="slope"] input');
    await waitForCondition(paths, { description: 'filled zones return', timeoutMs: 10000, isReady: value => value[1]?.fillOpacity > 0 });

    // Off, failure and recovery keep the controls where they are.
    await click(box); assert.equal((await paths()).length, 0); await panel(false); const off = await orange('off-again'); assert.ok(off < unpainted + 2000, `turning off removes the pixels: ${off}`);
    setMode('avalanche-error'); await navigate(`${origin}/peak.aspx?pid=2296&week-weather=map-first`);
    await wait(() => !!document.querySelector('[data-layer="avalanche"] input') && !document.querySelector<HTMLElement>('.bpb-map-layers')!.hidden, 'avalanche control after reload');
    await center(); await view([49.85, -122.3], 8); await panel(true);
    if (!await evaluate(selector => document.querySelector<HTMLInputElement>(selector)!.checked, box)) await click(box);
    await settled('error'); await detail();
    const place = () => evaluate(() => { const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }; return { row: rect('[data-layer="avalanche"]'), next: rect('[data-overlay="avalanche"] .bpb-layers-legend'), slider: rect('[data-overlay="avalanche"] input'), panel: rect('.bpb-layers-panel') }; });
    const failed = await place(); assert.match(await said(), /^Summit: forecast unavailable\. Couldn’t load Canadian and US forecasts\.$/); assert.match(await evaluate(() => document.querySelector<HTMLAnchorElement>('.bpb-layers-place-links a')!.href), /^https:\/\/avalanche\.org\/$/); await panel(false); await rightClick([49.85, -122.3]); assert.match((await menu()).text, /Couldn’t check Canadian forecasts/); assert.match((await menu()).links[0].href, /^https:\/\/avalanche\.ca\/map\?lat=/); await escape();
    await detail(); setMode('complete'); await click('[data-overlay="avalanche"] .bpb-layers-retry'); await settled();
    // Trouble is the last thing in the panel, so only its end may move.
    const controls = async () => ({ ...await place(), panel: null });
    assert.deepEqual(await controls(), { ...failed, panel: null }, 'recovery moves no control'); assert.equal(await amount(), '2 Moderate');
    assert.match(await said(), /^Summit: 2\sModerate until /); assert.equal(await evaluate(() => document.querySelector<HTMLAnchorElement>('.bpb-layers-place-links a')!.href), 'https://nwac.us/forecasts/avalanche/stevens-pass');

    // The slider must stay under the pointer when the zones reach 0%.
    const opacity = (value: string) => evaluate(next => { const slider = document.querySelector<HTMLInputElement>('[data-overlay="avalanche"] input[type="range"]')!; slider.value = next; slider.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    const steady = await controls(); await opacity('0'); assert.equal((await paths()).length, 0); assert.deepEqual((await place()).slider, steady.slider, 'the slider stays put at 0%'); await opacity('40'); assert.deepEqual(await controls(), steady);

    // A US failure is shown for a US peak wherever the map is, and Canada's zones carry on.
    await click(box); setMode('avalanche-us-error'); await navigate(`${origin}/peak.aspx?pid=2296&week-weather=map-first`);
    await wait(() => !!document.querySelector('[data-layer="avalanche"] input') && !document.querySelector<HTMLElement>('.bpb-map-layers')!.hidden, 'avalanche control after a second reload');
    await center(); await view([46.85, -121.76], 10); await panel(true);
    if (!await evaluate(selector => document.querySelector<HTMLInputElement>(selector)!.checked, box)) await click(box);
    await settled('error'); await detail(); await screenshotPage(path.join(output, `${engine}-us-error.png`));
    await view([49.85, -122.3], 8); await settled('error'); assert.match(await said(), /^Summit: forecast unavailable\. Couldn’t load US forecasts\.$/); assert.equal((await paths()).length, 3);
    await view([46.85, -121.76], 10); await settled('error'); setMode('complete'); await click('[data-overlay="avalanche"] .bpb-layers-retry'); await settled(); assert.equal(await amount(), '2 Moderate');

    const cases = [];
    for (const width of [1440, 375]) for (const theme of ['light', 'dark']) for (const zoom of [1, 2]) {
        await setZoom(1); await resize(width, 1100); await settings(theme); await setZoom(zoom); await center(); await view([49.85, -123.6], 8);
        await detail(); await settled(); await evaluate(() => document.querySelector('[data-overlay="avalanche"]')!.scrollIntoView({ block: 'nearest' }));
        const label = `${engine}-${width}-${theme}-${zoom}`;
        assert.deepEqual(await evaluate(() => [...document.querySelectorAll('[data-layer="avalanche"] .bpb-layers-summary, [data-overlay="avalanche"] .bpb-layers-legend > *')].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent)), [], `${label}: the rating and legend fit`); await screenshotPage(path.join(output, `${label}-panel.png`));
        await panel(false); await rightClick([49.85, -123.6]); const shown = await menu();
        assert.equal(shown.inside, true, `${label}: menu stays on screen`); assert.equal(shown.fits, true, `${label}: a long zone name wraps`); assert.equal(shown.links[0].focused, true); assert.ok(shown.links[0].height >= 44);
        await screenshotPage(path.join(output, `${label}-menu.png`)); await escape(); cases.push(label);
    }

    // 3D drapes the same zones from the same load.
    await setZoom(1); await resize(1440, 1100); await settings('light'); await center(); await view([46.85, -121.76], 10); await settled(); await panel(false);
    const loads = requests();
    await wait(() => (document.getElementById('bpb-terrain-toggle') as HTMLButtonElement | null)?.disabled === false, '3D available');
    await click('#bpb-terrain-toggle'); await wait(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'true', '3D renderer');
    await waitForCondition(amount, { description: 'the rating at the 3D center', timeoutMs: 10000, isReady: value => value === '2 Moderate' });
    const relief = [140, 75] as const; // shaded terrain is darker and tan by itself
    const draped = await waitForCondition(() => orange('terrain', ...relief), { description: '3D zone pixels', timeoutMs: 20000, isReady: count => count > 30000 });
    const inspectTerrain = async () => {
        const at = await evaluate(() => { const r = document.getElementById('bpb-terrain-frame')!.getBoundingClientRect(); return { x: r.x + r.width / 2 + 40, y: r.y + r.height / 2 + 40 }; });
        await clickPoint(at.x, at.y, 'right'); await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, '3D location menu');
        const shown = await menu(); await screenshotPage(path.join(output, `${engine}-terrain-menu.png`)); await escape(); return shown;
    };
    const inTerrain = await inspectTerrain(); assert.equal(inTerrain.links[0]?.href, 'https://nwac.us/forecasts/avalanche/stevens-pass'); assert.equal(inTerrain.links[0].focused, true); assert.equal(inTerrain.inside, true);
    await panel(true); await click(box); await panel(false);
    const bare = await waitForCondition(() => orange('terrain-off', ...relief), { description: 'turning off removes 3D pixels', timeoutMs: 10000, isReady: count => count < draped / 4 });
    assert.equal((await inspectTerrain()).links.length, 0, 'an off layer offers no forecast in 3D');
    await panel(true); await click(box); await panel(false); await waitForCondition(() => orange('terrain-again', ...relief), { description: '3D zones return', timeoutMs: 10000, isReady: count => count > draped / 2 });
    await click('#bpb-terrain-toggle'); await waitForCondition(paths, { description: 'zones return with 2D', timeoutMs: 10000, isReady: value => value.length === 5 });
    assert.equal(requests(), loads, '3D asks for nothing');

    // These pages name only a peak; the native peak page says where that is.
    for (const [kind, page] of [['ascent', '/climber/ascent.aspx?aid=7654321&weather=gpx'], ['undated ascent', '/climber/ascent.aspx?aid=7654321&weather=invalid'], ['full screen', '/map/BigMap.aspx?t=G&d=2296&gt=rc']]) {
        await navigate(origin + page);
        await wait(() => !!document.querySelector('[data-layer="avalanche"] input') && !document.querySelector<HTMLElement>('.bpb-map-layers')!.hidden, `${kind} map`);
        await evaluate(() => document.querySelector('iframe[src*="MasterMap"]')!.scrollIntoView({ block: 'center', behavior: 'instant' })); await panel(true);
        if (!await evaluate(selector => document.querySelector<HTMLInputElement>(selector)!.checked, box)) await click(box);
        await settled(); await detail(); assert.match(await said(), /^Summit: 2\sModerate until /); await screenshotPage(path.join(output, `${engine}-${kind.replace(' ', '-')}.png`));
    }
    assert.deepEqual(networkErrors, []);
    return { cases, pixels: { unpainted, painted, off, draped, bare }, requests: requests(), screenshots: output };
}
