#!/usr/bin/env node
/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Store and README stills of the built extension, running in hidden Chrome on
// local page fixtures. Nothing here redraws the product: a scene that needs a
// feature turns it on and photographs it. Peakbagger itself is never contacted;
// every request to it is answered from test/fixtures, with the climbers' names
// replaced. Only the 3D scene uses the network, for the public elevation and
// map tiles the feature itself loads. Pass scene names to render just those.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page, Route } from 'playwright';
import { closeServer, createResourceStack, listenServer } from './resource-stack.mts';
import { createFixtureCertificate, instrumentTerrainFrameHtml, instrumentTerrainFrameModule, patchVerificationSettings,
    resolveFixtureFile, sendFixtureError, sendFixtureFile, sendFixtureNotFound, sendFixtureText } from './browser-verification-fixtures.mts';
import { createVerificationRoot, launchVerificationChrome } from './verification-launch.mts';

type RequestListener = NonNullable<Parameters<typeof createServer>[1]>;
type IncomingMessage = Parameters<RequestListener>[0];
type ServerResponse = Parameters<RequestListener>[1];
type TerrainWindow = Window & { __bpbTerrainTestMap?: { loaded(): boolean; getSource(id: string): unknown; areTilesLoaded(): boolean;
    getZoom(): number; getContainer(): HTMLElement; jumpTo(camera: { bearing: number; zoom: number }): void } };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = (name: string) => path.join(root, 'store-assets', `${name}.png`);
const photo = path.join(root, 'store-assets/showcase-trip-report-mountain.png');
const PHOTO_URL = 'https://i.ibb.co/showcase/alpine-ridge.png';
const FIRST = ['Alex', 'Jamie', 'Sam', 'Terry', 'Dana', 'Lee', 'Robin', 'Casey', 'Morgan', 'Quinn', 'Avery', 'Riley', 'Jordan', 'Drew'];
const LAST = ['Walker', 'Rivera', 'Patel', 'Morgan', 'Brooks', 'James', 'Hale', 'Lind', 'Reyes', 'Foster', 'Stone', 'Chen', 'Frost', 'Nolan'];
// Peakbagger's order, and one name per climber for the first 196.
const nameFor = (index: number) => `${LAST[index % 14]}, ${FIRST[(index * 5 + Math.floor(index / 14)) % 14]}`;
const SCENES = ['beta-filter', 'dark-mode', 'trip-report', '3d-map', 'photo-topos'] as const;
const requested = process.argv.slice(2);
const unknown = requested.filter(name => !(SCENES as readonly string[]).includes(name));
assert.deepEqual(unknown, [], `Unknown scene. Choose from: ${SCENES.join(', ')}`);
const wants = (name: typeof SCENES[number]) => !requested.length || requested.includes(name);

// Peakbagger's own icons are not in the fixtures; this stands in for its GPS mark.
const GPS_MARK = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"><circle cx="7" cy="7" r="4" fill="#1a6b1a"/></svg>';
// Fixture pages mask account data, not the climbers and sites that a public
// page lists. A store image shows neither.
const withoutRealNames = (html: string): string => {
    const assigned = new Map<string, string>();
    return html.replace(/(<a\b[^>]*climber\.aspx\?cid=(\d+)[^>]*>)([^<]*)(<\/a>)/gi, (whole, open: string, cid: string, name: string, close: string) => {
        if (cid === '900001' || !name.trim()) return whole;
        if (!assigned.has(cid)) assigned.set(cid, nameFor(assigned.size));
        return `${open}${assigned.get(cid)}${close}`;
    });
};

const PAGES: Record<string, string> = {
    '/climber/PeakAscents.aspx': 'peakascents/2296-rainier-default-recent-year.html',
    '/climber/ascentedit.aspx': 'pages/climber-ascentedit.html',
    '/peak.aspx': 'pages/peak-rainier.html',
};
const site = (pathAndQuery: string) => `https://www.peakbagger.com${pathAndQuery}`;

const answer = async (route: Route): Promise<void> => {
    const url = new URL(route.request().url());
    if (url.href === PHOTO_URL) return route.fulfill({ contentType: 'image/png', body: await readFile(photo) });
    if (url.pathname === '/image/GPS.gif') return route.fulfill({ contentType: 'image/svg+xml', body: GPS_MARK });
    const fixture = url.hostname === 'www.peakbagger.com' ? PAGES[url.pathname] : undefined;
    if (!fixture) return route.abort();
    const html = await readFile(path.join(root, 'test/fixtures', fixture), 'utf8');
    return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        // The fixtures carry no images, and a broken-image icon is not the site's look.
        body: withoutRealNames(url.pathname === '/climber/PeakAscents.aspx'
            ? html.replace(/(<a href="https:\/\/example\.com\/"[^>]*>)[^<]*/gi, '$1example.com') : html).replace('</head>', '<style>img[src*="peakbagger.com/image/"]:not([src$="/GPS.gif"]) { display: none; } a[href*="Login" i] { visibility: hidden; } tr:has(> td > img[src*="/pbphoto/"]) { display: none; }</style></head>'),
    });
};

// The 3D scene runs the built map over the showcase ascent page, whose track is
// synthetic. Its basemap is the USGS topo map; elevation comes from Mapterhorn.
const USGS_TOPO = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile';
const serveTerrain = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
        const { pathname } = new URL(request.url ?? '/', site('/'));
        const tile = /^\/scripts\/showcase\/terrain-tiles\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(pathname);
        if (tile) {
            const upstream = await fetch(`${USGS_TOPO}/${tile[1]}/${tile[3]}/${tile[2]}`);
            sendFixtureText(response, upstream.status, Buffer.from(await upstream.arrayBuffer()), 'image/jpeg');
            return;
        }
        if (pathname === '/map/MasterMap.aspx') {
            const html = await readFile(path.join(root, 'scripts/showcase/terrain-native-map.html'), 'utf8');
            sendFixtureText(response, 200, html.replace('Synthetic topographic map', 'USGS Topo').replace('maxZoom: 18', 'maxZoom: 16')
                .replace(/attribution: '[^']*'/, "attribution: 'USGS The National Map'"), 'text/html; charset=utf-8');
            return;
        }
        const file = await resolveFixtureFile(pathname === '/climber/ascent.aspx' ? '/scripts/showcase/terrain.html' : pathname);
        if (!file) return sendFixtureNotFound(response);
        const transform = pathname === '/dist/terrain/terrain.html' ? instrumentTerrainFrameHtml
            : pathname === '/dist/terrain/terrain-frame.js' ? instrumentTerrainFrameModule : null;
        await sendFixtureFile(response, file, { transform } as unknown as Parameters<typeof sendFixtureFile>[2]);
    } catch (error) {
        sendFixtureError(response, error);
    }
};

const resources = createResourceStack();
let failure: unknown = null;
try {
    const profile = await createVerificationRoot(resources, 'bpb-store-screenshots-', 'store screenshot profile');
    const context: BrowserContext = await launchVerificationChrome(resources, 'store screenshot browser', profile, {
        extension: path.join(root, 'dist'),
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        colorScheme: 'light',
        reducedMotion: 'reduce',
    });
    await context.route(/^https:\/\//, answer);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 30_000 });
    const extension = `chrome-extension://${new URL(worker.url()).host}`;
    const open = async (url: string, width: number, height: number, ready: string): Promise<Page> => {
        const page = await context.newPage();
        await page.setViewportSize({ width, height });
        await page.goto(url);
        await page.locator(ready).first().waitFor();
        return page;
    };
    const settings = await open(`${extension}/options/options.html`, 1200, 800, '.side-nav [aria-current="true"]');
    const apply = (patch: Record<string, unknown>) => patchVerificationSettings(settings, patch);

    // One title, one sentence, then the screenshot at its own size.
    const compose = async (name: string, title: string, subtitle: string, shots: readonly Buffer[], dark = false, height?: number): Promise<void> => {
        const page = await context.newPage();
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.setContent(`<!doctype html><style>
            body { margin: 0; padding: 26px 40px 0; box-sizing: border-box; height: 800px; overflow: hidden; font: 16px/1.5 Tahoma, Geneva, sans-serif;
                color: ${dark ? '#c7c1b8' : '#404040'}; background: ${dark ? '#121314' : '#fff'}; text-align: center; }
            h1 { margin: 0; color: ${dark ? '#f0a09a' : '#800000'}; font: 700 30px/1.2 Arial, Helvetica, sans-serif; }
            p { margin: 5px 0 14px; }
            div { display: flex; justify-content: space-between; align-items: flex-start; }
            div { height: 678px; overflow: hidden; } img { display: block; ${height ? `height: ${height}px; object-fit: none; object-position: top; ` : ''}border: 1px solid ${dark ? '#4a5058' : '#b5b5b5'}; }
        </style><h1>${title}</h1><p>${subtitle}</p><div>${shots.map(shot => `<img src="data:image/png;base64,${shot.toString('base64')}">`).join('')}</div>`);
        await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())));
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        assert.equal(overflow, false, `${name}: the screenshots do not fit the frame`);
        await page.screenshot({ path: output(name) });
        await page.close();
    };

    if (wants('beta-filter')) {
        const page = await open(site('/climber/PeakAscents.aspx?pid=2296'), 1198, 760, '.pbaf-chip[data-filter-key="beta"]');
        await page.locator('.pbaf-chip[data-filter-key="beta"]').click();
        await page.locator('.pbaf-chip[data-filter-key="beta"][aria-pressed="true"]').waitFor();
        await page.mouse.move(0, 0);
        const top = await page.locator('h1').first().evaluate(heading => heading.getBoundingClientRect().top + scrollY - 14);
        await page.evaluate(y => scrollTo(0, y), top);
        await compose('showcase-2-beta-filter', 'Find the ascents with useful beta',
            'Filter a peak’s ascents by GPS track, trip report, link, month or climbing buddy.',
            [await page.screenshot({ clip: { x: 0, y: 0, width: 1198, height: 676 } })]);
        await page.close();
    }

    if (wants('dark-mode')) {
        await apply({ theme: 'dark' });
        const page = await open(site('/peak.aspx?pid=2296'), 740, 676, '#bpb-sun-calculator, .bpb-sun-calculator');
        await page.locator('html[data-bpb-theme="dark"]').waitFor();
        const left = await page.screenshot();
        await settings.bringToFront();
        await settings.setViewportSize({ width: 448, height: 676 });
        await settings.locator('html[data-bpb-theme="dark"]').waitFor();
        const right = await settings.screenshot();
        await compose('showcase-3-dark-mode-settings', 'Dark mode for all of Peakbagger',
            'One setting covers the site, the charts and the extension’s own pages.', [left, right], true);
        await apply({ theme: 'light' });
        await page.close();
    }

    if (wants('trip-report')) {
        const page = await open(site('/climber/ascentedit.aspx?pid=2296&cid=900001'), 1280, 1100, '.bpb-re-mode');
        const editor = page.locator('.bpb-re');
        const mode = (name: string) => page.locator('.bpb-re-mode', { hasText: name }).click();
        await mode('Markdown');
        await page.locator('.bpb-re-mdpane .cm-content').click();
        await page.keyboard.insertText(`## Alpine dawn\n\nThe ridge caught the first light as the valley filled with cloud.\n\n![Sunrise over an alpine ridge|400](${PHOTO_URL})\n\n**Route notes:** Dry rock, shaded snow, and a calm descent.\n`);
        // The preview redraws as it catches up, so ask the page rather than one image.
        const painted = (pane: string) => page.waitForFunction(selector => (document.querySelector<HTMLImageElement>(`${selector} img[src^="https:"]`)?.naturalWidth ?? 0) > 0, pane);
        await painted('.bpb-re-preview');
        const saved = () => page.locator('.bpb-re', { hasText: 'Draft saved' }).waitFor();
        await page.addStyleTag({ content: '.bpb-re { width: 592px !important; } .bpb-re :is(.bpb-re-surface, .bpb-re-mdsplit) { height: 560px !important; max-height: none !important; }' });
        await page.mouse.move(0, 0);
        await saved();
        const markdown = await editor.screenshot();
        await mode('Rich text');
        await painted('.bpb-re-surface');
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.mouse.move(0, 0);
        await saved();
        const rich = await editor.screenshot();
        const heights = [rich, markdown].map(png => png.readUInt32BE(20));
        await compose('showcase-5-trip-report-editor-light', 'Write trip reports in rich text or Markdown',
            'Add photos, preview Markdown as you type, and recover unsaved drafts.', [rich, markdown], false, Math.min(...heights));
        await page.close();
    }

    if (wants('3d-map')) {
        const certificate = await createFixtureCertificate({ host: 'www.peakbagger.com', label: 'store terrain' });
        resources.defer('store terrain certificate', () => certificate.remove());
        const server = createServer({ key: certificate.key, cert: certificate.cert }, serveTerrain);
        resources.defer('store terrain server', () => closeServer(server));
        await listenServer(server, 0, '127.0.0.1');
        const terrainProfile = await createVerificationRoot(resources, 'bpb-store-terrain-', 'store terrain profile');
        const terrain = await launchVerificationChrome(resources, 'store terrain browser', terrainProfile, {
            viewport: { width: 1300, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'light',
            trustArgs: certificate.chromeTrustArgs, hosts: ['www.peakbagger.com 127.0.0.1'],
        });
        const page = await terrain.newPage();
        await page.goto(`https://www.peakbagger.com:${(server.address() as AddressInfo).port}/climber/ascent.aspx?map=wide&viewport=1200x678&mode=terrain`);
        await page.locator('html[data-bpb-terrain-fixture-ready="true"]').waitFor();
        await page.locator('#bpb-terrain-toggle').click();
        const loaded = () => {
            const frame = document.getElementById('bpb-terrain-frame') as HTMLIFrameElement | null;
            const map = (frame?.contentWindow as TerrainWindow | null | undefined)?.__bpbTerrainTestMap;
            // Asking about a source before the map loads raises a map error,
            // which the product rightly treats as a failed renderer.
            return !!map?.loaded() && !!map.getSource('terrain') && map.areTilesLoaded();
        };
        const tilesLoaded = () => page.evaluate(loaded);
        const tilesIn = () => page.waitForFunction(loaded, undefined, { timeout: 60_000 });
        await tilesIn();
        const renderer = await page.frameLocator('#bpb-terrain-frame').locator('canvas.maplibregl-canvas').evaluate(canvas => {
            const gl = (canvas as HTMLCanvasElement).getContext('webgl2')!, info = gl.getExtension('WEBGL_debug_renderer_info');
            return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) as string;
        });
        assert.ok(renderer && !/software|swiftshader|llvmpipe/i.test(renderer), `Hardware WebGL required: ${renderer}`);
        const view = async (bearing: number, zoom: number): Promise<Buffer> => {
            await page.evaluate(([turn, closer]) => {
                const map = ((document.getElementById('bpb-terrain-frame') as HTMLIFrameElement).contentWindow as TerrainWindow).__bpbTerrainTestMap!;
                if (turn || closer) map.jumpTo({ bearing: turn!, zoom: map.getZoom() + closer! });
                (map.getContainer().ownerDocument.activeElement as HTMLElement | null)?.blur();
            }, [bearing, zoom]);
            await tilesIn();
            // Late tiles fade in after they load: take the first frame that repeats.
            const box = (await page.locator('#bpb-terrain-frame').boundingBox())!;
            // The page draws its own border, so leave the frame's out.
            const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
            let previous = await page.screenshot({ clip });
            for (let attempt = 0; attempt < 40; attempt++) {
                await page.waitForTimeout(500);
                const next = await page.screenshot({ clip });
                if (next.equals(previous) && await tilesLoaded()) return next;
                previous = next;
            }
            throw new Error('The 3D map did not settle.');
        };
        await compose('showcase-4-3d-mapping', 'See the track on 3D terrain', 'Turn on 3D maps to tilt, rotate and zoom around an ascent’s GPS track.', [await view(0, 0)]);
        await compose('screenshot-4-gpx-terrain-scenic', 'Look at the route from any side', 'The track stays on the ground as you move around the mountain.', [await view(-70, 0.5)]);
        await page.close();
    }

    if (wants('photo-topos')) {
        const page = await open(`${extension}/photos/photos.html`, 1280, 800, '#photo-file');
        await page.setInputFiles('#photo-file', photo);
        await page.locator('#photo-overlay').waitFor();
        await page.waitForFunction(() => /Fit/.test((document.getElementById('photo-zoom') as HTMLSelectElement).selectedOptions[0]?.textContent ?? '')
            && !(document.getElementById('photo-title') as HTMLInputElement).disabled);
        const stage = (await page.locator('#photo-stage').boundingBox())!;
        const at = (x: number, y: number) => page.mouse.click(stage.x + stage.width * x, stage.y + stage.height * y);
        await page.locator('[data-tool="route"]').click();
        for (const [x, y] of [[.545, .72], [.56, .6], [.535, .5], [.56, .4], [.59, .3], [.612, .2]] as const) await at(x, y);
        await page.locator('#finish-route').click();
        for (const [tool, x, y] of [['belay', .59, .61], ['bolt', .51, .47], ['pitch', .62, .5], ['rappel', .64, .24]] as const) {
            await page.locator(`[data-tool="${tool}"]`).click();
            await at(x, y);
        }
        await page.locator('#photo-title').fill('Alpine ridge');
        await page.locator('[data-tool="select"]').click();
        await at(.2, .2);
        await page.waitForFunction(() => /Saved/.test(document.getElementById('save-status')!.textContent ?? '')
            && /\d/.test(document.getElementById('output-summary')!.textContent ?? ''));
        await page.mouse.move(700, 790);
        await page.screenshot({ path: output('showcase-6-photo-topos') });
        await page.close();
    }
} catch (error) {
    failure = error;
}
await resources.dispose(failure);
