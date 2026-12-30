/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Real-browser DOM tier: tests whose behavior depends on layout, scrolling,
// trusted input, focus or browser-specific DOM, which jsdom cannot establish.
// Tests live under test/dom, outside the `npm test` glob, and import
// their types from here; scripts/verify-dom.mts runs them through
// `npm run verify -- dom`.
//
// Each case runs in a fresh context, a few at a time in separate headless
// browsers (scripts/browser-pool.mts). Pages are served at their real HTTPS
// Peakbagger URL entirely through request routing (no server, certificate or
// live network); every other request is aborted. `chrome`/`browser` stubs are
// installed by init script, and built IIFE bundles come from dist/ (or a
// disposable copy passed with --dist).
// This tier does not load the extension: execution worlds, the manifest,
// worker and bridge remain `npm run verify -- browsers` territory.

import assert from 'node:assert/strict';
import { access, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { retainBrowserFailure, watchFixtureRequests } from './browser-verification-evidence.mts';
import { fixtureContentType, fixtureHost, projectRoot } from './browser-verification-fixtures.mts';
import { settingsSchema } from '../src/settings/settings-schema.ts';
import { assertChromeLaunchAllowed } from './chrome-launch-guard.mts';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { defaultJobs, runInBrowsers } from './browser-pool.mts';
import { createResourceStack, settleWithTimeout } from './resource-stack.mts';

export const DOM_ORIGIN = `https://${fixtureHost}`;
export const DOM_ENGINES = ['chrome', 'firefox'] as const;
export type DomEngine = typeof DOM_ENGINES[number];

export interface DomStubOptions {
    // Initial `bpbSettings` in stubbed sync storage.
    settings?: Record<string, unknown>;
    // Initial stubbed local storage.
    local?: Record<string, unknown>;
}

export interface DomContext {
    readonly page: Page;
    readonly engine: DomEngine;
    // Serves a fixture or built file at an absolute HTTPS Peakbagger URL path.
    route(pathname: string, body: string | Buffer, contentType?: string): Promise<void>;
    // Navigates to a routed path and waits for the load event.
    open(pathname: string): Promise<void>;
    // Evaluates built bundles (dist-relative) in the page, in the given order.
    inject(...bundles: string[]): Promise<void>;
    // Reads a built file from the selected build directory.
    built(file: string): Promise<Buffer>;
}

export interface DomCase {
    readonly name: string;
    readonly viewport?: { width: number; height: number };
    readonly stub?: DomStubOptions;
    readonly trustFixtureCertificate?: boolean;
    /** A touch screen, which also matches `(pointer: coarse)`. */
    readonly touch?: boolean;
    /** IANA zone for the page's clock and Intl; omitted, the host's zone applies. */
    readonly timezoneId?: string;
    run(context: DomContext): Promise<void>;
}

export interface DomSuite {
    readonly name: string;
    readonly cases: readonly DomCase[];
}

export const defineDomSuite = (suite: DomSuite): DomSuite => suite;

// Installed by init script before any page script runs. It must stay
// self-contained: Playwright serializes it into each engine's page.
function installExtensionStub({ settings, local, deviceKeys }: { settings: Record<string, unknown>; local: Record<string, unknown>; deviceKeys: readonly string[] }) {
    type Values = Record<string, unknown>;
    type Listener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void;
    const listeners = new Set<Listener>();
    const messages: unknown[] = [];
    const area = (values: Values, name: string) => ({
        // Like the real API, a missing key is absent from the result.
        async get(keys?: string | string[] | Values | null) {
            if (keys == null) return { ...values };
            const present = (key: string) => Object.hasOwn(values, key);
            if (typeof keys === 'string') return present(keys) ? { [keys]: values[keys] } : {};
            if (Array.isArray(keys)) return Object.fromEntries(keys.filter(present).map(key => [key, values[key]]));
            return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, present(key) ? values[key] : fallback]));
        },
        async set(patch: Values) {
            const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
            for (const [key, value] of Object.entries(patch)) {
                changes[key] = { oldValue: values[key], newValue: value };
                values[key] = value;
            }
            for (const listener of listeners) listener(changes, name);
        },
        async remove(keys: string | string[]) {
            const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
                if (!Object.hasOwn(values, key)) continue;
                changes[key] = { oldValue: values[key] };
                delete values[key];
            }
            if (Object.keys(changes).length) for (const listener of listeners) listener(changes, name);
        },
    });
    const event = () => ({ addListener() {}, removeListener() {}, hasListener: () => false });
    const sync: Values = { bpbSettings: { ...settings } }, stored: Values = { ...local };
    const syncArea = area(sync, 'sync'), localArea = area(stored, 'local');
    const api = {
        storage: {
            sync: syncArea, local: localArea, session: area({}, 'session'),
            onChanged: { addListener: (fn: Listener) => { listeners.add(fn); }, removeListener: (fn: Listener) => { listeners.delete(fn); } },
        },
        runtime: {
            id: 'dom-tier',
            getURL: (file: string) => new URL(`/dist/${file}`, location.origin).href,
            getManifest: () => ({ version: '0.0.0-dom' }),
            onMessage: event(),
            // Settings writes behave like the worker's queue for this page;
            // any other route answers empty, as an idle worker would.
            async sendMessage(message: { type?: string; patch?: Values }) {
                messages.push(structuredClone(message));
                if (message?.type === 'SETTINGS_PATCH') {
                    const patch = Object.entries(message.patch ?? {});
                    const device = patch.filter(([key]) => deviceKeys.includes(key)), portable = patch.filter(([key]) => !deviceKeys.includes(key));
                    const record = () => (stored.bpbDeviceSettings as { settings?: Values } | undefined)?.settings;
                    if (device.length) await localArea.set({ bpbDeviceSettings: { schemaVersion: 1, settings: { ...record(), ...Object.fromEntries(device) } } });
                    if (portable.length) await syncArea.set({ bpbSettings: { ...(sync.bpbSettings as Values), ...Object.fromEntries(portable) } });
                    return { ok: true, settings: { ...(sync.bpbSettings as Values), ...record() } };
                }
                return {};
            },
        },
        permissions: {
            contains: async () => false, request: async () => false, remove: async () => true,
            onAdded: event(), onRemoved: event(),
        },
        tabs: { create: async () => ({}), query: async () => [], getCurrent: async () => undefined },
    };
    Object.defineProperty(globalThis, '__bpbDomTier', { value: { messages }, configurable: true });
    Object.defineProperty(globalThis, 'chrome', { value: api, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'browser', { value: api, configurable: true, writable: true });
}

type DiscoveredDomSuite = DomSuite & { readonly file: string };

export interface DomSelection {
    engines: DomEngine[];
    filter: string | null;
    suite: string | null;
    dist: string;
    // Only the production-scale browser tests (`*.scale.browser.mts`), which
    // the default run leaves to `npm run test:scale`.
    scale: boolean;
    // How many tests run at once, each in its own browser.
    jobs: number;
}

// Rejects unknown arguments rather than running a narrower set than asked.
export function domSelection(args: readonly string[], cwd = projectRoot): DomSelection {
    const engines: DomEngine[] = [];
    let filter: string | null = null, suite: string | null = null, dist = path.join(cwd, 'dist'), scale = false, jobs: number | null = null;
    for (let index = 0; index < args.length; index++) {
        const value = args[index]!;
        if ((DOM_ENGINES as readonly string[]).includes(value)) {
            if (engines.includes(value as DomEngine)) throw new Error(`DOM tier engine ${value} was selected twice.`);
            engines.push(value as DomEngine);
        } else if (value === '--scale') {
            if (scale) throw new Error('DOM tier --scale was given twice.');
            scale = true;
        } else if (value === '--jobs') {
            if (jobs !== null) throw new Error('DOM tier --jobs was given twice.');
            const count = args[++index] ?? '';
            if (!/^[1-9]\d?$/.test(count)) throw new Error('DOM tier --jobs requires a number from 1 to 99.');
            jobs = Number(count);
        } else if (value === '--suite' || value.startsWith('--suite=')) {
            if (suite !== null) throw new Error('DOM tier --suite was given twice.');
            const selection = value === '--suite' ? args[++index] : value.slice('--suite='.length);
            if (!selection?.trim() || selection.startsWith('--')) throw new Error('DOM tier --suite requires a name or path.');
            suite = selection.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^test\/dom\//, '');
            if (!suite) throw new Error('DOM tier --suite requires a name or path.');
        } else if ((value === '--case' || value === '--dist') && args[index + 1] && !args[index + 1]!.startsWith('--')) {
            if (value === '--case') {
                if (filter !== null) throw new Error('DOM tier --case was given twice.');
                filter = args[++index]!;
            } else dist = path.resolve(cwd, args[++index]!);
        } else throw new Error(`Unknown DOM tier argument: ${value}. Usage: verify -- dom [chrome] [firefox] [--scale] [--suite TEXT] [--case TEXT] [--dist DIR] [--jobs N]`);
    }
    return { engines: engines.length ? engines : [...DOM_ENGINES], filter, suite, dist, scale,
        // Scale tests measure time, so nothing runs beside them unless asked.
        jobs: jobs ?? (scale ? 1 : defaultJobs()) };
}

export async function loadDomSuites(directory = path.join(projectRoot, 'test', 'dom')): Promise<DiscoveredDomSuite[]> {
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.dom.mts'))
        .map(entry => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();
    const suites: DiscoveredDomSuite[] = [];
    for (const file of files) {
        const module = await import(pathToFileURL(path.join(directory, file)).href) as { default?: DomSuite };
        assert.ok(module.default?.cases?.length, `${file} must default-export a suite with cases`);
        suites.push({ ...module.default, file });
    }
    return suites;
}

// Serves files from the selected build directory only, after resolving
// symlinks, so a routed path cannot escape it.
const builtReader = async (dist: string) => {
    const base = await realpath(dist).catch(() => { throw new Error(`DOM tier build directory ${dist} does not exist; run npm run build.`); });
    await access(path.join(base, 'manifest.json')).catch(() => { throw new Error(`${dist} is not a built extension (no manifest.json).`); });
    return async (file: string) => {
        const resolved = await realpath(path.resolve(base, file));
        if (!resolved.startsWith(base + path.sep)) throw new Error(`Refusing a path outside the build directory: ${file}`);
        return readFile(resolved);
    };
};

type BuiltReader = Awaited<ReturnType<typeof builtReader>>;

// Playwright newPage() has no timeout, even when the context has a default.
// On setup failure the runner aborts the engine and closes its owned browser.
// Allow Playwright's 30 s graceful-close watchdog time to kill it and reap its profile.
export const DOM_BROWSER_CLEANUP_MS = 45_000;
export const openDomTestPage = (context: BrowserContext, label: string) =>
    settleWithTimeout(context.newPage(), `${label} context.newPage()`, 30_000);

const createContext = async (browser: Browser, engine: DomEngine, item: DomCase, built: BuiltReader, label: string) => {
    const context = await browser.newContext({
        viewport: item.viewport ?? { width: 1000, height: 760 },
        // Outbound requests still pass the fixture's closed route registry.
        ignoreHTTPSErrors: item.trustFixtureCertificate === true,
        ...(item.touch ? { hasTouch: true } : {}),
        ...(item.timezoneId ? { timezoneId: item.timezoneId } : {}),
    });
    const routes = new Map<string, { body: string | Buffer; contentType: string }>();
    // Every request a case causes must be one it planned: a missing built
    // asset or a request leaving the fixture origin fails the case.
    const unexpected: string[] = [];
    await context.route('**/*', async (route: Route) => {
        const url = new URL(route.request().url());
        if (url.origin !== DOM_ORIGIN) {
            unexpected.push(`aborted ${url.origin}`);
            return route.abort();
        }
        const fixture = routes.get(url.pathname);
        if (fixture) return route.fulfill({ status: 200, body: fixture.body, contentType: fixture.contentType });
        if (url.pathname.startsWith('/dist/')) {
            try {
                const file = decodeURIComponent(url.pathname.slice('/dist/'.length));
                return await route.fulfill({ status: 200, body: await built(file), contentType: fixtureContentType(file) });
            }
            catch { unexpected.push(`missing ${url.pathname}`); return route.fulfill({ status: 404, body: 'Missing built file' }); }
        }
        unexpected.push(`unrouted ${url.pathname}`);
        return route.fulfill({ status: 404, body: 'Not a DOM tier fixture' });
    });
    const requests = watchFixtureRequests(context, DOM_ORIGIN);
    await context.addInitScript(installExtensionStub, { settings: item.stub?.settings ?? {}, local: item.stub?.local ?? {},
        deviceKeys: settingsSchema.DEVICE_KEYS });
    const page = await openDomTestPage(context, `${engine} ${label}`);
    page.setDefaultTimeout(10_000);
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const domContext: DomContext = {
        page, engine, built,
        async route(pathname, body, contentType = 'text/html') { routes.set(pathname, { body, contentType }); },
        async open(pathname) { await page.goto(new URL(pathname, DOM_ORIGIN).href, { waitUntil: 'load' }); },
        async inject(...bundles) {
            for (const bundle of bundles) await page.addScriptTag({ content: (await built(bundle)).toString('utf8') });
        },
    };
    return { context, domContext, pageErrors, unexpected, requests };
};

function launchDomFirefox(): Promise<Browser> {
    assertFirefoxLaunchAllowed();
    return firefox.launch({ headless: true });
}

export async function runDomTier(
    args: readonly string[],
    suites?: readonly (DomSuite & { file?: string })[],
    report: (record: Record<string, unknown>) => void = record => console.log(JSON.stringify(record)),
    { allowEmpty = false, hardwareWebGL = false, launchFirefox = launchDomFirefox }: {
        allowEmpty?: boolean;
        hardwareWebGL?: boolean;
        launchFirefox?: () => Promise<Browser>;
    } = {},
): Promise<number> {
    const selection = domSelection(args);
    const loaded = suites ?? await loadDomSuites();
    const matchingSuites = loaded.filter(suite => !selection.suite ||
        suite.name.includes(selection.suite) || suite.file?.includes(selection.suite));
    const selected = matchingSuites.flatMap(suite => suite.cases.map(item => ({ item, label: `${suite.name}: ${item.name}` })))
        .filter(({ label }) => !selection.filter || label.includes(selection.filter));
    // The DOM tier command also runs in-page browser tests, which may be the
    // only match; it then checks that the whole selection executed something.
    if (allowEmpty && !selected.length) return 0;
    if (selection.suite && !matchingSuites.length) throw new Error(`No DOM tier suite matches ${JSON.stringify(selection.suite)}.`);
    if (!selected.length) throw new Error(`No DOM tier case matches ${JSON.stringify(selection.filter)}.`);
    const built = await builtReader(selection.dist);
    const resources = createResourceStack();
    let failure: unknown = null, executed = 0, evidenceRetained = false;
    try {
        for (const engine of selection.engines) {
            // Full Chrome for Testing in new headless mode, not the headless shell.
            if (engine === 'chrome') assertChromeLaunchAllowed();
            const launch = () => engine === 'chrome'
                ? chromium.launch({ channel: 'chromium', headless: true,
                    ...(hardwareWebGL ? { ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] } : {}) })
                : launchFirefox();
            const runCase = async ({ item, label }: typeof selected[number], browser: Browser) => {
                const startedAt = performance.now();
                const { context, domContext, pageErrors, unexpected, requests } = await createContext(browser, engine, item, built, label);
                let caseError: unknown = null;
                try {
                    await item.run(domContext);
                    assert.deepEqual(pageErrors, [], `${label}: uncaught page errors`);
                    assert.deepEqual(unexpected, [], `${label}: unexpected requests`);
                    executed++;
                    report({ tier: 'dom', engine, version: browser.version(), hidden: true, case: label,
                        viewport: item.viewport ?? { width: 1000, height: 760 }, durationMs: Math.round(performance.now() - startedAt), result: 'passed' });
                } catch (error) {
                    caseError = error;
                    // One evidence directory: keep the first failure's.
                    if (!evidenceRetained) {
                        evidenceRetained = true;
                        await retainBrowserFailure({ context, fixtureOrigin: DOM_ORIGIN, requests, test: `${engine} ${label}` } as unknown as Parameters<typeof retainBrowserFailure>[0]);
                    }
                    throw error;
                } finally {
                    // A close failure must not replace the case's own error.
                    await context.close().catch(error => { if (!caseError) throw error; });
                }
            };
            await runInBrowsers({ items: selected, nameOf: ({ label }) => `${engine} ${label}`, launch, run: runCase, resources,
                onFailure: ({ label }, message) => report({ tier: 'dom', engine, case: label, result: 'failed', failure: message }),
                label: `${engine} DOM tier browser`,
                closeTimeoutMs: DOM_BROWSER_CLEANUP_MS,
                // Hardware rendering shares one GPU and its cases time frames.
                jobs: hardwareWebGL ? 1 : selection.jobs });
        }
        // Retries are off: a case that passes only on re-run is a bug in the case.
        assert.equal(executed, selected.length * selection.engines.length, 'every selected DOM tier case must execute');
        report({ verification: 'dom', engines: selection.engines, executedCases: executed });
    } catch (error) { failure = error; }
    await resources.dispose(failure as null);
    return executed;
}
