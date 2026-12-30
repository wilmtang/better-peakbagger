// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference lib="dom" />
/// <reference types="chrome" />
import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { createFixtureCertificate, createBrowserFixtureServer, waitForCondition as untypedWaitForCondition } from './browser-verification-fixtures.mts';
import { createResourceStack, listenServer, closeServer } from './resource-stack.mts';
import { snowMapDocument, snowMapDem } from './verify-snow-map-fixture.mts';
import { prepareFirefoxSource } from './run-firefox.mts';
import { quitFirefoxDriver, stopOwnedFirefoxProcesses } from './firefox-verifier-processes.mts';
import { setFirefoxContentViewport } from './firefox-content-viewport.mts';
import { createVerificationRoot, launchVerificationChrome, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';
import type { Driver as FirefoxDriver } from 'selenium-webdriver/firefox.js';

const waitForCondition = untypedWaitForCondition as unknown as <T>(read: () => T | Promise<T>, options: { description: string; timeoutMs: number; isReady?: (value: T) => boolean }) => Promise<T>;
// Browser-neutral page access: Playwright evaluates the function, WebDriver its source.
type PageFn = <T>(fn: (arg: never) => T, arg?: unknown) => Promise<Awaited<T>>;
type Field = HTMLInputElement;
type Rect = { x: number; y: number; w: number; h: number };
interface CellGeometry { trigger: Rect; action: Rect; carriers: Rect; source: Rect; heading: Rect; following: Rect; scrollY: number }
import { CELL_CARRIERS } from '../src/maps/cell-coverage.ts';

const [kind, ...args] = process.argv.slice(2);
assert.ok(['chrome', 'firefox'].includes(kind) && !args.length, 'Usage: node scripts/verify-cell-coverage.mts chrome|firefox');
const output = process.env.BPB_VERIFY_CELL_SCREENSHOT_DIR;
const resources = createResourceStack(); let failure: unknown = null, diagnostics: (() => Promise<unknown>) | undefined;
try {
    const temporaryRoot = await createVerificationRoot(resources, 'bpb-cell-coverage-', 'cell coverage profiles');
    console.log(`Cell coverage disposable root: ${temporaryRoot}`);
    const nativeHTML = (await snowMapDocument()).replace('</script></body>', 'window.L_FIX=L.tileLayer(new URLSearchParams(location.search).get(\'base\'),{crossOrigin:true,referrerPolicy:\'no-referrer\',maxNativeZoom:11}).addTo(mapsPlaceholder);</script></body>');
    const fixture = await createBrowserFixtureServer({ temporaryRoot, masterMapDocument: nativeHTML,
        bigMapDocument: '<!doctype html><style>body{margin:0;font:14px system-ui}h1,h2{margin:8px}iframe{display:block;width:100%;height:650px;border:0}</style><h1 id="heading">Peakbagger map</h1><iframe id="if"></iframe><h2 id="following">Following native content</h2><script>document.getElementById("if").src="/map/MasterMap.aspx?t=A&d=2296&base="+encodeURIComponent(new URLSearchParams(location.search).get("base"));</script>' } as never);
    resources.defer('cell coverage HTTPS fixture', () => fixture.close());
    const certRoot = path.join(temporaryRoot, 'provider'); await mkdir(certRoot);
    const certificate = await createFixtureCertificate({ directory: certRoot as never }); assert.ok(certificate); resources.defer('coverage provider certificate', () => certificate.remove());
    let basePNG: Buffer | undefined; const masks: Record<string, Buffer> = {}, requests: { carrier: string; tile: number[] }[] = [], origins = new Set<string | undefined>();
    // A tile the view reaches later is a fair request. A tile already served is not.
    const served = new Set<string>(), repeated: string[] = [];
    // Per carrier: serve, hold or fail. Held requests answer once released.
    const modes: Record<string, string> = { att: 'ready', tmo: 'ready', vzw: 'ready' }, held: (() => void)[] = [];
    let lastRequest = 0;
    const release = (next: Partial<typeof modes>) => { Object.assign(modes, next); held.splice(0).forEach(resolve => resolve()); };
    resources.defer('coverage held tiles', () => release({ att: 'ready', tmo: 'ready', vzw: 'ready' }));
    const provider = createServer(certificate, async (request, response) => {
        const url = new URL(request.url!, 'https://cell.example.com'), carrier = CELL_CARRIERS.find(item => url.pathname.includes(`/${item.service}/`))!;
        lastRequest = performance.now(); requests.push({ carrier: carrier.id, tile: url.pathname.split('/').slice(-3).map(Number) }); origins.add(request.headers.origin);
        assert.equal(request.headers.cookie, undefined); assert.equal(request.headers.referer, undefined); assert.equal(url.search, '');
        const key = `${carrier.id}/${requests.at(-1)!.tile.join('/')}`; if (served.has(key)) repeated.push(key);
        if (modes[carrier.id] === 'hold') await new Promise<void>(resolve => held.push(resolve));
        const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
        if (modes[carrier.id] === 'error') { response.writeHead(404, headers); response.end(); return; }
        response.writeHead(200, { ...headers, 'content-type': 'image/png' }); response.end(masks[carrier.id]); served.add(key);
    });
    resources.defer('coverage provider server', () => closeServer(provider)); await listenServer(provider, 0, '127.0.0.1');
    const providerOrigin = `https://cell.example.com:${(provider.address() as AddressInfo).port}`, origin = `https://www.peakbagger.com:${fixture.port}`;
    const source = path.join(temporaryRoot, 'extension'); await cp(path.resolve('dist'), source, { recursive: true });
    // Only the fixed ArcGIS origin is redirected to controlled HTTPS responses.
    // All shipped state, controls, rendering, manifest and bridge code remain.
    for (const file of ['content/map-layers.js', 'terrain/terrain-frame.js']) {
        const filename = path.join(source, file), text = await readFile(filename, 'utf8');
        assert.ok(text.includes('https://tiles.arcgis.com'));
        const transformed = text.replaceAll('https://tiles.arcgis.com', providerOrigin);
        await writeFile(filename, transformed);
    }
    let evaluate: PageFn, admin: PageFn, click: (selector: string) => Promise<unknown>, key: (selector: string, value: string) => Promise<unknown>,
        viewport: (size: { width: number; height: number }) => Promise<unknown>, screenshot: (file?: string) => Promise<Buffer>, terrain: PageFn,
        version: string, navigate: (url: string) => Promise<unknown>;
    if (kind === 'chrome') {
        const trust = '--ignore-certificate-errors-spki-list=' + [fixture, certificate].map(item => item.chromeTrustArgs[0].split('=').slice(1).join('=')).join(',');
        const context = await launchVerificationChrome(resources, 'coverage Chrome', path.join(temporaryRoot, 'profile'), {
            viewport: { width: 1440, height: 1000 }, ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
            trustArgs: [trust], args: ['--no-proxy-server'], hosts: [PEAKBAGGER_HOST_RULE, 'cell.example.com 127.0.0.1'], extension: source });
        await context.route('https://tiles.mapterhorn.com/**', route => route.fulfill({ contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' }, body: snowMapDem }));
        await context.route('https://base.example.com/**', route => route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: basePNG }));
        const options = await context.newPage(); await options.goto('chrome://extensions-internals/');
        const extension = await options.waitForFunction(() => { try { return JSON.parse(document.body.innerText).find((item: { name: string; id: string }) => item.name === 'Better Peakbagger'); } catch { return false; } }).then(handle => handle.jsonValue());
        await options.goto(`chrome-extension://${extension.id}/options/options.html`);
        const page = await context.newPage();
        const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        diagnostics = async () => ({ errors: errors.slice(-6), state: await page.evaluate(() => ({ url: location.href, text: document.body.innerText.slice(0, 500), controls: [...document.querySelectorAll<HTMLElement>('.bpb-map-layers')].map(el => ({ hidden: el.hidden, style: el.getAttribute('style') })), frames: [...document.querySelectorAll('iframe')].map(el => ({ src: el.src, text: el.contentDocument?.body?.innerText.slice(0, 300), leaflet: typeof (el.contentWindow as unknown as { L?: unknown } | null)?.L, map: !!(el.contentWindow as unknown as { mapsPlaceholder?: unknown } | null)?.mapsPlaceholder })) })) });
        evaluate = (fn, arg) => page.evaluate(fn as (value: unknown) => never, arg); admin = (fn, arg) => options.evaluate(fn as (value: unknown) => never, arg);
        click = selector => page.locator(selector).click(); key = (selector, value) => page.locator(selector).press(value);
        viewport = size => page.setViewportSize(size); navigate = url => page.goto(url);
        screenshot = file => page.screenshot(file ? { path: file } : {});
        terrain = async fn => { const frame = await page.locator('#bpb-terrain-frame').elementHandle(); return (await frame!.contentFrame())!.evaluate(fn as () => never); };
        version = context.browser()!.version();
    } else {
        const { Builder, By, Key } = await import('selenium-webdriver'), firefox = (await import('selenium-webdriver/firefox.js')).default;
        const prepared = await prepareFirefoxSource({ temporaryRoot, distDir: source }); resources.defer('coverage Firefox source', () => prepared.cleanup());
        resources.defer('coverage Firefox processes', () => stopOwnedFirefoxProcesses(temporaryRoot));
        const profile = path.join(temporaryRoot, 'profile'); await mkdir(profile);
        const options = new firefox.Options().addArguments('-headless', '-no-remote').setProfile(profile)
            .setPreference('network.dns.localDomains', 'www.peakbagger.com,cell.example.com').setPreference('network.proxy.type', 0)
            .setPreference('webgl.sanitize-unmasked-renderer', false).setPreference('webgl.disable-angle', false);
        options.enableBidi(); options.setAcceptInsecureCerts(true);
        if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
        assertFirefoxLaunchAllowed();
        const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
            .setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access', `--profile-root=${temporaryRoot}`)).build() as FirefoxDriver;
        resources.defer('coverage Firefox driver', () => quitFirefoxDriver(driver, temporaryRoot));
        const addon = await driver.installAddon(prepared.sourceDir, true);
        await driver.setContext(firefox.Context.CHROME);
        const optionsURL = await driver.executeScript<string>('return WebExtensionPolicy.getByID(arguments[0]).getURL("options/options.html");', addon);
        await driver.setContext(firefox.Context.CONTENT); await driver.get(optionsURL); const optionsHandle = await driver.getWindowHandle();
        await driver.switchTo().newWindow('tab'); const mapHandle = await driver.getWindowHandle();
        evaluate = (fn, arg) => driver.executeScript(`return (${fn})(arguments[0]);`, arg ?? null) as Promise<never>;
        admin = async (fn, arg) => { await driver.switchTo().window(optionsHandle); try { return await (evaluate(fn, arg) as Promise<never>); } finally { await driver.switchTo().window(mapHandle); } };
        click = async selector => (await driver.findElement(By.css(selector))).click();
        key = async (selector, value) => (await driver.findElement(By.css(selector))).sendKeys(value === 'Space' ? Key.SPACE : Key.ENTER);
        viewport = size => setFirefoxContentViewport(driver, size); navigate = url => driver.get(url);
        screenshot = async file => { const data = Buffer.from(await driver.takeScreenshot(), 'base64'); if (file) await writeFile(file, data); return data; };
        terrain = async fn => { await driver.switchTo().frame(await driver.findElement(By.id('bpb-terrain-frame'))); try { return await (evaluate(fn) as Promise<never>); } finally { await driver.switchTo().defaultContent(); } };
        const bidi = await driver.getBidi(); await bidi.subscribe('network.beforeRequestSent');
        const intercept = (event: { isBlocked: boolean; request: { url: string; request: string } }) => {
            if (!event.isBlocked || !/^https:\/\/(?:tiles\.mapterhorn\.com|base\.example\.com)\//.test(event.request.url)) return;
            const base = event.request.url.startsWith('https://base.example.com/');
            void bidi.send({ method: 'network.provideResponse', params: { request: event.request.request, statusCode: 200,
                headers: [{ name: 'content-type', value: { type: 'string', value: base ? 'image/png' : 'image/webp' } }, { name: 'access-control-allow-origin', value: { type: 'string', value: '*' } }], body: { type: 'base64', value: (base ? basePNG! : snowMapDem).toString('base64') } } });
        };
        bidi.on('network.beforeRequestSent', intercept); resources.defer('coverage Firefox listener', () => bidi.off('network.beforeRequestSent', intercept));
        await bidi.send({ method: 'network.addIntercept', params: { phases: ['beforeRequestSent'], urlPatterns: [{ type: 'pattern', protocol: 'https', hostname: 'tiles.mapterhorn.com' }, { type: 'pattern', protocol: 'https', hostname: 'base.example.com' }] } });
        version = (await driver.getCapabilities()).getBrowserVersion() as string;
    }
    const wait = <T,>(read: () => T | Promise<T>, description: string) => waitForCondition(read, { description, timeoutMs: 30000 });
    const patch = (update: object) => admin(async (settingsPatch: object) => ((globalThis as { browser?: typeof chrome }).browser || chrome).runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: settingsPatch }), update);
    await patch({ enable3dMap: true, showWeather: false, showSnotel: false, showSunMoon: false, terrainCacheLimitMb: 0, theme: 'light' });
    // AT&T covers the left two thirds of each tile, T-Mobile the right two
    // thirds and Verizon the top third, so every combination and a gap appear.
    const AREAS: Record<string, number[]> = { att: [0, 0, 170, 256], tmo: [86, 0, 170, 256], vzw: [0, 0, 256, 85] };
    for (const { id, source: rgb } of CELL_CARRIERS) masks[id] = Buffer.from(await admin(({ rgb: fill, area }: { rgb: number[]; area: number[] }) => {
        const c = document.createElement('canvas'); c.width = c.height = 256; const ctx = c.getContext('2d')!;
        ctx.fillStyle = `rgb(${fill.join(',')})`; ctx.fillRect(area[0], area[1], area[2], area[3]); return c.toDataURL().split(',')[1];
    }, { rgb: rgb as number[], area: AREAS[id] }), 'base64');
    basePNG = Buffer.from(await admin(() => { const c = document.createElement('canvas'); c.width = c.height = 256; const ctx = c.getContext('2d')!; ctx.fillStyle = '#e5e5e5'; ctx.fillRect(0, 0, 256, 256); return c.toDataURL().split(',')[1]; }), 'base64');
    await navigate(`${origin}/map/BigMap.aspx?t=A&d=2296&c=900001&base=${encodeURIComponent('https://base.example.com/{z}/{x}/{y}.png')}`);
    await wait(() => evaluate(() => !!document.querySelector('.bpb-layers-trigger') && !document.querySelector<Field>('.bpb-map-layers')!.hidden), 'shipped Overlays control');
    await click('.bpb-layers-trigger'); await click('[data-layer="cell"] .bpb-layers-disclosure');
    assert.equal(requests.length, 0, 'opening controls requests no coverage');
    const DETAIL = '[data-overlay="cell"]', checkbox = '[data-layer="cell"] input', retry = `${DETAIL} .bpb-layers-retry`;
    const carrier = (id: string) => `${DETAIL} [data-carrier="${id}"] input`, only = (label: string) => `${DETAIL} [aria-label="Only ${label}"]`;
    const geometry = () => evaluate((): CellGeometry => {
        const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
        return { trigger: rect('.bpb-layers-trigger'), action: rect('[data-overlay="cell"] .bpb-layers-retry'), carriers: rect('[data-overlay="cell"] .bpb-layers-land-types'),
            source: rect('[data-overlay="cell"] .map-layer-source'), heading: rect('#heading'), following: rect('#following'), scrollY };
    });
    const stable = (a: CellGeometry, b: CellGeometry, label: string) => {
        for (const region of ['trigger', 'action', 'carriers', 'source', 'heading', 'following'] as const) if (region !== 'action' || a.action.w && b.action.w) for (const side of ['x', 'y', 'w', 'h'] as const)
            assert.ok(Math.abs(a[region][side] - b[region][side]) <= 1, `${label}: ${region}.${side} ${JSON.stringify({ a, b })}`);
        assert.equal(a.scrollY, b.scrollY, `${label}: reading position`);
    };
    const summary = (text: string) => waitForCondition(() => evaluate(() => {
        const row = document.querySelector('[data-layer="cell"]')!, status = row.querySelector<Field>('.bpb-layers-row-status');
        return status && !status.hidden && status.textContent ? status.textContent : row.querySelector('.bpb-layers-summary')!.textContent!.trim();
    }), { description: `the coverage row says ${text}`, timeoutMs: 30000, isReady: value => value.startsWith(text) });
    const feedback = () => evaluate(() => document.querySelector('[data-overlay="cell"] .bpb-layers-feedback > span')!.textContent);
    // Counts map pixels close to each carrier's color at full opacity.
    const painted = async () => evaluate(async ({ data, colors }: { data: string; colors: number[][] }) => {
        const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height; const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data, counts = colors.map(() => 0), scale = canvas.width / innerWidth;
        const active3d = document.getElementById('bpb-terrain-toggle')?.getAttribute('aria-pressed') === 'true';
        const area = document.querySelector(active3d ? '#bpb-terrain-frame' : '#if')!.getBoundingClientRect();
        const covers = [...document.querySelectorAll('.bpb-map-layers,.bpb-layers-panel')].map(el => el.getBoundingClientRect());
        for (let i = 0; i < pixels.length; i += 4) {
            const x = (i / 4 % canvas.width) / scale, y = Math.floor(i / 4 / canvas.width) / scale;
            if (x < area.left || x >= area.right || y < area.top || y >= area.bottom || covers.some(r => x >= r.left && x < r.right && y >= r.top && y < r.bottom)) continue;
            const hit = colors.findIndex(color => color.every((value, channel) => Math.abs(value - pixels[i + channel]) <= 24)); if (hit >= 0) counts[hit]++;
        }
        return counts;
    }, { data: (await screenshot()).toString('base64'), colors: CELL_CARRIERS.map(item => item.color as number[]) });
    const shows = (ids: string[], description: string) => waitForCondition(painted, { description, timeoutMs: 30000,
        isReady: counts => CELL_CARRIERS.every(({ id }, i) => ids.includes(id) ? counts[i] > 1500 : counts[i] < 60) });
    // MapLibre asks for 16 images at a time, so on a busy machine a 3D view arrives
    // in batches, up to a second apart, and the row reads as finished in between. A
    // step taken there meets loading again, when Retry correctly does nothing.
    const settled = async (text: string) => { await wait(() => performance.now() - lastRequest > 2500, 'coverage requests settle'); await summary(text); };
    const opacity = (value: number) => evaluate((next: string) => { const slider = document.querySelector<Field>('[data-overlay="cell"] input[type=range]')!; slider.value = next; for (const type of ['input', 'change']) slider.dispatchEvent(new Event(type, { bubbles: true })); }, String(value));
    const theme = (value: string) => evaluate((next: string) => { document.documentElement.dataset.bpbTheme = next; const doc = (document.getElementById('if') as HTMLIFrameElement | null)?.contentDocument; if (doc) doc.documentElement.dataset.bpbTheme = next; }, value);
    const shot = async (name: string) => { if (output) { await mkdir(output, { recursive: true }); await screenshot(path.join(output, `cell-${kind}-${name}.png`)); } };
    let renderer: string | null | undefined, cases = 0;

    for (const dimension of ['2d', '3d']) {
        if (dimension === '3d') {
            await wait(() => evaluate(() => (document.getElementById('bpb-terrain-toggle') as Field | null)?.disabled === false), 'terrain available');
            await key(checkbox, 'Space'); await shows([], 'off removes 2D coverage'); // So 3D starts with nothing loaded.
            await click('#bpb-terrain-toggle');
            await wait(() => evaluate(() => document.getElementById('bpb-terrain-toggle')?.getAttribute('aria-pressed') === 'true'), 'terrain active');
            renderer = await terrain(() => { const gl = document.querySelector<HTMLCanvasElement>('canvas.maplibregl-canvas')!.getContext('webgl2')!, ext = gl.getExtension('WEBGL_debug_renderer_info'); return (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) as string; });
            assert.ok(renderer && !/swiftshader|software|llvmpipe/i.test(renderer), `hardware renderer required: ${renderer}`);
        }
        served.clear(); repeated.length = 0; // Each renderer keeps its own coverage.
        for (const id of ['att', 'tmo', 'vzw']) modes[id] = 'hold';
        await key(checkbox, 'Space'); await opacity(100); await summary('Loading'); await wait(() => held.length > 0, 'held coverage tiles');
        const start = await geometry(); assert.equal(await feedback(), 'Loading coverage…');
        release({ att: 'ready', tmo: 'error', vzw: 'ready' }); await summary('Partly loaded'); await settled('Partly loaded'); stable(start, await geometry(), `${dimension} loading → one carrier missing`);
        assert.equal(await feedback(), 'T-Mobile coverage didn’t load.'); await shows(['att', 'vzw'], 'the other carriers stay visible');
        const failed = await geometry(); // Retry is hidden until something fails, so its own place is measured from here.
        requests.length = 0; await evaluate((selector: string) => document.querySelector<HTMLElement>(selector)!.focus(), retry);
        release({ tmo: 'hold' }); await key(retry, 'Enter'); await summary('Loading'); stable(failed, await geometry(), `${dimension} retry pending`);
        await wait(() => held.length > 0, 'retry reaches the provider');
        release({ tmo: 'ready' }); await summary('3 carriers'); await settled('3 carriers'); stable(failed, await geometry(), `${dimension} retry → success`);
        assert.ok(requests.some(request => request.carrier === 'tmo')); assert.deepEqual(repeated, [], 'Retry asks only for what is missing');
        assert.equal(await evaluate((selector: string) => document.activeElement === document.querySelector(selector), retry), true, 'Retry keeps focus');
        await shows(['att', 'tmo', 'vzw'], 'stripes show every carrier'); await shot(`${dimension}-stripes`); cases++;

        await key(only('Verizon'), 'Enter'); await summary('Verizon'); await shows(['vzw'], 'Only shows one carrier');
        await key(carrier('vzw'), 'Space'); await summary('No carriers'); await shows([], 'no carriers clears the map'); stable(start, await geometry(), `${dimension} no carriers`);
        assert.equal(await feedback(), 'Choose a carrier to show coverage.');
        await key(carrier('att'), 'Space'); await key(carrier('tmo'), 'Space'); await summary('2 carriers'); await shows(['att', 'tmo'], 'two carriers share the map');
        assert.deepEqual(repeated, [], `${dimension} changing carriers reuses coverage already loaded`);
        await key(carrier('vzw'), 'Space'); await shows(['att', 'tmo', 'vzw'], 'every carrier returns'); await opacity(50); stable(start, await geometry(), `${dimension} carrier changes`); cases++;

        for (const width of [1440, 375]) for (const value of ['light', 'dark']) {
            await viewport({ width, height: 1000 }); await theme(value); await summary('3 carriers'); await shot(`${dimension}-${width}-${value}`);
            assert.equal(await evaluate(() => { const panel = document.querySelector('.bpb-layers-panel')!; return panel.scrollWidth > panel.clientWidth || document.documentElement.scrollWidth > innerWidth; }), false, `${width}px ${value} has no sideways overflow`); cases++;
        }
        await evaluate(() => { document.querySelector<HTMLElement>('.bpb-map-layers')!.style.fontSize = '26px'; });
        assert.equal(await evaluate(() => { const panel = document.querySelector('.bpb-layers-panel')!; return panel.scrollWidth > panel.clientWidth; }), false, 'enlarged text wraps'); await shot(`${dimension}-375-dark-200pct`);
        await evaluate(() => { document.querySelector<HTMLElement>('.bpb-map-layers')!.style.fontSize = ''; });
        await theme('light'); await viewport({ width: 1440, height: 1000 }); await opacity(100); cases++;
    }
    await click('#bpb-terrain-toggle'); await wait(() => evaluate(() => document.getElementById('bpb-terrain-toggle')?.getAttribute('aria-pressed') === 'false'), 'back to 2D');
    await summary('3 carriers'); await shows(['att', 'tmo', 'vzw'], 'coverage turned on in 3D carries back to 2D');
    assert.ok(origins.has(origin) && [...origins].some(value => /^(?:chrome|moz)-extension:\/\//.test(String(value))), 'page and extension origins both reach the provider');
    console.log(JSON.stringify({ verification: 'cell-coverage', browser: kind, version, hidden: true, renderer, cases, viewports: ['1440x1000', '375x1000'], proof: 'real extension; fixture coverage tiles and synthetic DEM' }));
} catch (error) { failure = error; if (diagnostics) console.error(JSON.stringify(await diagnostics())); } finally { await resources.dispose(failure as null); }
