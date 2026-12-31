// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Loads the derived Firefox extension in a disposable headless profile. This
// deliberately starts as a narrow vertical slice: prove Firefox interprets its
// manifest, starts background.js, and runs both execution worlds before the
// broader browser fixtures are shared with the Chrome verifier.
/* global document, location, window */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { waitForImageDownload } from './image-download-completion.mts';

import { Builder, By, Key, until } from 'selenium-webdriver';
import type { WebElement } from 'selenium-webdriver';
import { Button, Origin } from 'selenium-webdriver/lib/input.js';
import firefox from 'selenium-webdriver/firefox.js';

import {
    createBrowserFixtureServer,
    createScaleAnalyzerGpx,
    createSyntheticCaptureJob,
    createSyntheticCapturePayload,
    fixtureHost,
    installAnalyzerBfcacheProbe,
    readAnalyzerBfcacheState,
    readAnalyzerChartState,
    readDraftsManagerReadiness,
    readScaleChartState,
    readSunCalculatorGeometry,
    readPeakSunPlacement,
    storeUrls,
    surfaceSelectors,
    verificationViewport,
    waitForCondition,
    waitForWindowUrl,
    webdriverScript,
} from './browser-verification-fixtures.mts';
import { prepareFirefoxSource } from './run-firefox.mts';
import { assertPeakMapLinks, readPeakMapLinks } from './peak-map-links-verification.mts';
import { TERRAIN_COORDINATOR_LOAD_TIMEOUT_MS } from '../src/terrain/terrain-coordinator.ts';
import {
    isRetryableFirefoxStartup,
    quitFirefoxDriver,
    stopOwnedFirefoxProcesses,
} from './firefox-verifier-processes.mts';
import { suspectSegments, segmentsGpx } from '../test/helpers/suspect-gpx.mts';
import { verifyGpxSegments } from './verify-gpx-segments.mts';
import { verifySettingsNavigation, readDisconnectedGithubControls } from './verify-settings-navigation.mts';
import { verifyClimberMembership } from './verify-climber-membership.mts';
import { verifyClimberHoverCard } from './verify-climber-hover-card.mts';
import { prepareSignedOut, verifySignedOutExtension } from './signed-out-extension-verification.mts';
import { installClimberCardCloseProbe } from './climber-card-close-diagnostics.mts';
import { verifyProfilePreparation } from './verify-profile-preparation.mts';
import { readCompressedGpxFixture } from '../test/helpers/gpx-fixtures.mts';
import { createResourceStack } from './resource-stack.mts';
import { retainBrowserFailure } from './browser-verification-evidence.mts';
import { assertVerificationBrowser } from './verification-browser-identity.mts';
import { setFirefoxContentViewport as setContentViewport, withFirefoxContentViewport } from './firefox-content-viewport.mts';

// Fixture types. Node strips these annotations in place, so page-world callback
// source is unchanged when Selenium serializes it.
type FixtureElement = HTMLInputElement & HTMLDetailsElement & HTMLImageElement & HTMLAnchorElement;
type FixtureRecord = Record<string, unknown>;
type WebDriver = firefox.Driver;
type FixtureEvent = KeyboardEvent & MouseEvent;
type FixtureRow = { localId: string; objects: { style: { opacity: number } }[]; blob: Blob };
type SettingsTopology = { options: { id: number; windowId: number; active?: boolean }[]; source: { id: number; windowId: number; active?: boolean }; windowCount: number };
declare global {
    interface Window {
        __bpbTerrainForgeryDrained: boolean;
        __bpbForgedTerrainReady: boolean;
        __bpbSettingsActivationEvents: FixtureRecord[];
        __bpbSettingsActivationListening: boolean;
    }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const firefoxSunTheme = process.env.BPB_VERIFY_FIREFOX_SUN_THEME === 'light' ? 'light' : 'dark';

async function startFirefoxDriver(options: firefox.Options, profileRoot: string) {
    assertFirefoxLaunchAllowed();
    for (let attempt = 1; attempt <= 2; attempt++) {
        const service = new firefox.ServiceBuilder().addArguments(
            '--allow-system-access',
            `--profile-root=${profileRoot}`,
        );
        try {
            return await new Builder()
                .forBrowser('firefox')
                .setFirefoxOptions(options)
                .setFirefoxService(service)
                .build();
        } catch (error) {
            await stopOwnedFirefoxProcesses(profileRoot);
            if (attempt === 1 && isRetryableFirefoxStartup(error)) {
                console.warn('Firefox WebDriver exited cleanly during startup; retrying once after verifier-owned cleanup.');
                continue;
            }
            throw error;
        }
    }
    throw new Error('Firefox WebDriver startup exhausted its retry');
}

async function extensionBaseUrl(driver: WebDriver, addonId: string) {
    await driver.setContext(firefox.Context.CHROME);
    try {
        return await driver.executeScript(`
      const policy = WebExtensionPolicy.getByID(arguments[0]);
      return policy ? policy.getURL("") : null;
    `, addonId);
    } finally {
        await driver.setContext(firefox.Context.CONTENT);
    }
}

function assertState(condition: unknown, message: string, state?: unknown) {
    if (!condition) {
        throw new Error(state === undefined ? message : `${message}: ${JSON.stringify(state)}`);
    }
}

async function writeElementScreenshot(driver: WebDriver, selector: string, outputPath: string) {
    if (!outputPath) return;
    const screenshot = await driver.findElement(By.css(selector)).takeScreenshot(true);
    await writeFile(outputPath, screenshot, 'base64');
}

async function waitForScript<T = unknown>(
    driver: WebDriver,
    script: string,
    description: string,
    timeout = 15_000,
    isReady: (state: T) => unknown = Boolean,
): Promise<T> {
    const state = await waitForCondition(() => driver.executeScript<T | null | false>(script), {
        description, timeoutMs: timeout,
        isReady: value => value !== null && value !== false && isReady(value),
    });
    if (state === null || state === false) throw new Error(`No result for ${description}`);
    return state;
}

function waitForPageFunction<T>(
    driver: WebDriver, probe: () => T | false | null, description: string, timeout?: number,
    isReady?: (state: T) => unknown,
): Promise<T> {
    return waitForScript<T>(driver, webdriverScript(probe), description, timeout, isReady);
}

async function evaluatePageRealm(driver: WebDriver, expression: string) {
    const bidi = await driver.getBidi();
    const context = await driver.getWindowHandle();
    const response = await bidi.send({
        method: 'script.evaluate',
        params: {
            expression,
            target: { context },
            awaitPromise: true,
            resultOwnership: 'none',
        },
    }) as { type: string; error: unknown; message: unknown; result: { type: string; exceptionDetails: { text: string } } };
    if (response.type === 'error') {
        throw new Error(`${response.error}: ${response.message}`);
    }
    if (response.result?.type === 'exception') {
        throw new Error(response.result.exceptionDetails?.text || 'page-realm script failed');
    }
    return response.result;
}

async function main() {
    const resources = createResourceStack();
    let primaryError = null;
    let extensionEvidenceBaseUrl;
    let driver!: WebDriver;
    let fixture!: Awaited<ReturnType<typeof createBrowserFixtureServer>>;
    let firefoxBfcacheResult = null;
    let verificationSummary;
    try {
        const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'better-peakbagger-firefox-verify-'));
        const stopOwnedProcesses = async () => {
            await stopOwnedFirefoxProcesses(temporaryRoot);
        };
        const removeTemporaryRoot = async () => {
            await rm(temporaryRoot, { recursive: true, force: true });
        };
        resources.defer('Firefox verification root', removeTemporaryRoot);
        resources.defer('Firefox owned processes', stopOwnedProcesses);
        const profileTemplate = path.join(temporaryRoot, 'profile');
        await mkdir(profileTemplate);

        const suppliedSource = process.env.BPB_VERIFY_EXTENSION_SOURCE
            ? path.resolve(process.env.BPB_VERIFY_EXTENSION_SOURCE)
            : null;
        const prepared = suppliedSource ? null : await prepareFirefoxSource({ temporaryRoot });
        if (prepared) resources.defer('prepared Firefox extension', () => prepared.cleanup());
        const extensionSource = suppliedSource || prepared!.sourceDir;
        const capitolRegressionGpx =
            await readCompressedGpxFixture('capitol-2021-segment-order.gpx.gz.b64');
        fixture = await createBrowserFixtureServer({
            temporaryRoot,
            analyzerGpx: capitolRegressionGpx,
            analyzerGpxByCase: { scale: createScaleAnalyzerGpx(), suspect: segmentsGpx(suspectSegments()) },
        } as unknown as Parameters<typeof createBrowserFixtureServer>[0]);
        resources.defer('Firefox browser fixture', () => fixture.close());
        const buddyListFixture = await readFile(
            path.join(root, 'test', 'fixtures', 'pages', 'report-buddy-list.html'),
            'utf8',
        );

        const options = (new firefox.Options()
            .addArguments('-headless', '-no-remote')
            .enableBidi() as firefox.Options)
            .setProfile(profileTemplate)
            .setPreference('network.dns.localDomains', [
                fixtureHost,
                'peakbagger.com',
                'tiles.mapterhorn.com',
                'tiles.maptoolkit.org',
                'caltopo.s3.amazonaws.com',
                'ctusfs.s3.amazonaws.com',
                'tileserver.trimbleoutdoors.com',
                'a.tile.opentopomap.org',
                'tile.openstreetmap.org',
                'services.arcgisonline.com',
            ].join(','))
            .windowSize(verificationViewport);
        // Photo Topos Export lands here instead of a save dialog.
        const downloadDir = path.join(temporaryRoot, 'downloads');
        await mkdir(downloadDir);
        options.setPreference('browser.download.folderList', 2);
        options.setPreference('browser.download.dir', downloadDir);
        options.setPreference('browser.download.useDownloadDir', true);
        options.setPreference('browser.download.always_ask_before_handling_new_types', false);
        options.setAcceptInsecureCerts(true);
        if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);

        driver = await startFirefoxDriver(options, temporaryRoot) as WebDriver;
        resources.defer('Firefox WebDriver', () => quitFirefoxDriver(driver, temporaryRoot));
        const capabilities = await driver.getCapabilities();
        console.log(`Verification browser: ${assertVerificationBrowser({
            name: capabilities.getBrowserName(), version: capabilities.getBrowserVersion(),
            expectedName: 'firefox', expectedVersion: process.env.BPB_EXPECT_FIREFOX_VERSION,
        })}`);
        await driver.manage().setTimeouts({ pageLoad: 20_000, script: 15_000 });

        const addonId = await driver.installAddon(extensionSource, true);
        // This add-on exists only in the owned disposable profile. Closing the
        // session and removing that profile releases it; a separate uninstall
        // adds a needless Marionette round trip during shutdown.
        const baseUrl = await extensionBaseUrl(driver, addonId) as string;
        if (!baseUrl?.startsWith('moz-extension://')) {
            throw new Error(`Firefox reported an invalid extension origin: ${JSON.stringify(baseUrl)}`);
        }
        extensionEvidenceBaseUrl = baseUrl;

        // Exercise the worker and compressed assets from the temporary add-on
        // itself before loading any basemap or contacting any map provider.
        await driver.get(new URL('map/peak-map.html', baseUrl).href);
        const search = await driver.wait(until.elementLocated(By.css('button[aria-controls="place-search-panel"]')), 10_000);
        await search.click();
        await driver.findElement(By.css('.place-search-input')).sendKeys('Emmons Glacier');
        await waitForPageFunction(driver, () => ({
            result: document.querySelector('.place-search-option strong')?.textContent,
            status: document.querySelector('.place-search-status')?.textContent,
        }), 'offline search in the Firefox package', 20_000, state => state.result === 'Emmons Glacier');

        const optionsUrl = new URL('options/options.html', baseUrl).href;
        const favoritesUrl = new URL('options/favorites.html', baseUrl).href;
        await driver.get(optionsUrl);
        try {
            await verifySettingsNavigation({
                navigate: hash => driver.get(`${optionsUrl}${hash}`),
                evaluate: (fn, ...args) => driver.executeScript(webdriverScript(fn, ...args)),
                resize: (width, height) => driver.manage().window().setRect({ width, height }),
                toggle: selector => driver.findElement(By.css(selector)).sendKeys(Key.SPACE),
                click: async selector => {
                    const link = await driver.findElement(By.css(selector));
                    // Firefox's overlay horizontal scrollbar can cover a
                    // chip's center just after scrolling. Use an exposed
                    // point inside the link for a real pointer click.
                    await driver.executeScript(
                        'arguments[0].scrollIntoView({ block: "nearest", inline: "center" });', link,
                    );
                    const point = await driver.executeScript((element: FixtureElement) => {
                        const rect = element.getBoundingClientRect();
                        const x = rect.left + rect.width / 2;
                        const y = rect.top + rect.height / 4;
                        if (!element.contains(document.elementFromPoint(x, y))) {
                            throw new Error('Settings navigation link has no exposed click target');
                        }
                        return { x: Math.round(x), y: Math.round(y) };
                    }, link);
                    await driver.actions({ async: true }).move({ origin: 'viewport' as never, ...(point as { x: number; y: number }) }).click().perform();
                },
                back: () => driver.navigate().back(),
                forward: () => driver.navigate().forward(),
                wait: fn => waitForPageFunction(driver, fn, 'Firefox settings navigation'),
                screenshot: process.env.BPB_VERIFY_SETTINGS_NAVIGATION_SCREENSHOT_DIR ? async name => {
                    await writeFile(path.join(process.env.BPB_VERIFY_SETTINGS_NAVIGATION_SCREENSHOT_DIR as string,
                        `firefox-${name}.png`), await driver.takeScreenshot(), 'base64');
                } : null,
            });
        } finally {
            await driver.manage().window().setRect(verificationViewport);
            await driver.get(optionsUrl);
        }
        const runtimeProbe = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.runtime.sendMessage({ type: 'CAPTURE_STATUS', tabId: -1 })
                .then(value => done({ ok: true, value: value ?? null }))
                .catch(error => done({ ok: false, error: String(error) }));
        }) as { ok: unknown; error: unknown };
        if (!runtimeProbe?.ok) {
            throw new Error(`Firefox background did not answer CAPTURE_STATUS: ${runtimeProbe?.error || 'no reply'}`);
        }
        await waitForPageFunction(driver, readDisconnectedGithubControls,
            'opt-in GitHub climber sync disabled before setup', 5000, state => state?.ready);

        const extensionState = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            const keys = {
                sync: 'bpbBrowserVerifySync',
                local: 'bpbBrowserVerifyLocal',
                session: 'bpbBrowserVerifySession',
            };
            const changed = new Promise(resolve => {
                const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
                    if (area === 'local' && changes[keys.local]?.newValue === 'local') {
                        api.storage.onChanged.removeListener(listener);
                        resolve(true);
                    }
                };
                api.storage.onChanged.addListener(listener);
            });
            Promise.all([
                api.storage.sync.set({ [keys.sync]: 'sync' }),
                api.storage.local.set({ [keys.local]: 'local' }),
                api.storage.session.set({ [keys.session]: 'session' }),
            ]).then(async () => {
                const [sync, local, session, onChanged] = await Promise.all([
                    api.storage.sync.get(keys.sync),
                    api.storage.local.get(keys.local),
                    api.storage.session.get(keys.session),
                    changed,
                ]);
                await Promise.all([
                    api.storage.sync.remove(keys.sync),
                    api.storage.local.remove(keys.local),
                    api.storage.session.remove(keys.session),
                ]);
                done({
                    origin: globalThis.location.origin,
                    version: api.runtime.getManifest().version,
                    optionsOpenInTab: api.runtime.getManifest().options_ui?.open_in_tab,
                    values: [sync[keys.sync], local[keys.local], session[keys.session]],
                    onChanged,
                });
            }).catch(error => done({ error: String(error) }));
        }) as { origin: string; version: unknown; optionsOpenInTab: boolean; onChanged: unknown; values: unknown[] };
        assertState(
            extensionState.origin.startsWith('moz-extension://'),
            'Firefox options did not use a moz-extension origin',
            extensionState,
        );
        assertState(
            extensionState.version && await driver.findElement(By.id('about-version')).getText()
        === `Version ${extensionState.version}` && extensionState.optionsOpenInTab === false,
            'Firefox options did not render the manifest version',
            extensionState,
        );
        assertState(
            extensionState.onChanged && extensionState.values.join(',') === 'sync,local,session',
            'Firefox storage areas or storage.onChanged did not round-trip',
            extensionState,
        );
        const imgbbSaved = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.runtime.sendMessage({
                type: 'PHOTO_IMGBB_SAVE_KEY',
                key: 'browser-verification-only',
            }).then(response => {
                globalThis.dispatchEvent(new Event('focus'));
                done(response);
            }).catch(error => done({ error: String(error) }));
        }) as { ok: unknown };
        assertState(
            imgbbSaved?.ok,
            'Firefox Settings could not save the ImgBB verifier key',
            imgbbSaved,
        );
        const firefoxImgbbOptions = await waitForScript<{ removeVisible: boolean; status: string }>(
            driver,
            `const status = document.getElementById("imgbb-key-status")?.textContent || "";
       if (!status.startsWith("Key saved.")) return null;
       return {
         status,
         removeVisible: !document.getElementById("imgbb-key-remove")?.hidden
       };`,
            'the Firefox ImgBB connection status',
            5_000,
            value => !!value,
        );
        assertState(
            firefoxImgbbOptions.removeVisible && /Uploads need access to api\.imgbb\.com/.test(firefoxImgbbOptions.status || ''),
            'Firefox Settings did not own the saved ImgBB connection',
            firefoxImgbbOptions,
        );

        const photoUrl = new URL('photos/photos.html?mode=library', baseUrl).href;
        await driver.get(photoUrl);
        const firefoxPhotoLibrary = await waitForScript<{
            heading?: string;
            boundary?: string;
            credentialHidden: boolean;
            horizontalOverflow: boolean;
        }>(
            driver,
            `const status = document.getElementById("photo-backup-status")?.textContent || "";
       if (/Checking/.test(status)) return null;
       return {
         heading: document.getElementById("library-heading")?.textContent,
         boundary: document.querySelector(".backup-card")?.textContent,
         status,
         credentialHidden: !document.getElementById("credential-card") && !document.getElementById("imgbb-dialog")?.open,
         horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
       };`,
            'the Firefox photo-library recovery surface',
            5_000,
            value => !!value,
        );
        assertState(
            firefoxPhotoLibrary.heading === 'Photo library'
        && /photo-library\.json/.test(firefoxPhotoLibrary.boundary || '')
        && /Original images, API keys, and remote deletion links stay on this device/.test(
            firefoxPhotoLibrary.boundary || '',
        )
        && firefoxPhotoLibrary.credentialHidden === true
        && !firefoxPhotoLibrary.horizontalOverflow,
            'Firefox did not render the photo library or metadata-only recovery boundary',
            firefoxPhotoLibrary,
        );
        await driver.findElement(By.id('show-editor')).click();
        await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const canvas = globalThis.document.createElement('canvas');
            canvas.width = 900;
            canvas.height = 600;
            const drawing = canvas.getContext('2d');
            drawing!.fillStyle = '#8fc7e8';
            drawing!.fillRect(0, 0, 900, 600);
            drawing!.fillStyle = '#566b60';
            drawing!.beginPath();
            drawing!.moveTo(0, 600);
            drawing!.lineTo(300, 220);
            drawing!.lineTo(500, 430);
            drawing!.lineTo(700, 150);
            drawing!.lineTo(900, 600);
            drawing!.closePath();
            drawing!.fill();
            canvas.toBlob(blob => {
                const transfer = new globalThis.DataTransfer();
                transfer.items.add(new File([blob!], 'firefox-verification-topo.png', { type: 'image/png' }));
                const input = globalThis.document.getElementById('photo-file');
                Object.defineProperty(input, 'files', { configurable: true, value: transfer.files });
                input!.dispatchEvent(new Event('change', { bubbles: true }));
                done(true);
            }, 'image/png');
        });
        // The photo opens asynchronously; locate by polling, since an eager
        // findElement runs once while the workspace is still empty.
        const openWorkspace = await driver.wait(until.elementLocated(By.css('#editor-workspace:not(.is-empty)')), 5_000);
        await driver.wait(until.elementIsVisible(openWorkspace), 5_000);
        await driver.findElement(By.id('photo-caption')).sendKeys('Firefox verification mountain route');
        const firefoxPhotoEditor = await waitForScript<{
            upload?: string;
            viewport: { width: number;
            height: number } | null;
            horizontalOverflow: boolean;
        }>(
            driver,
            `const saved = document.getElementById("save-status")?.textContent || "";
       if (!/Saved on this device/.test(saved)) return null;
       const viewport = document.getElementById("photo-viewport")?.getBoundingClientRect();
       return {
         saved,
         upload: document.getElementById("upload-insert")?.textContent?.trim(),
         viewport: viewport ? { width: viewport.width, height: viewport.height } : null,
         horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
       };`,
            'the Firefox photo editor autosave',
            5_000,
            value => !!value,
        );
        assertState(
            /^Upload to ImgBB…?$/.test(firefoxPhotoEditor.upload ?? '')
        && firefoxPhotoEditor.viewport !== null
        && firefoxPhotoEditor.viewport.width > 300
        && firefoxPhotoEditor.viewport.height > 300
        && !firefoxPhotoEditor.horizontalOverflow,
            'Firefox did not decode and autosave the packaged photo editor',
            firefoxPhotoEditor,
        );

        // Copy resolves with an image/png item in Gecko. An instrumented run
        // found this packaged page may write to the clipboard with no user
        // gesture at all under WebDriver, so no browser check here can tell a
        // write started inside the click from one started after the encode;
        // test/photos/photo-output.test.mts guards that ordering instead.
        await driver.findElement(By.id('copy-image')).click();
        const firefoxCopy = await waitForScript<{ label?: string }>(
            driver,
            `const label = document.getElementById("copy-image")?.textContent?.trim();
       const toast = document.getElementById("toast");
       if (label === "Copied") return { label };
       if (toast && !toast.hidden && /copy/i.test(document.getElementById("toast-message")?.textContent || "")) {
         return { label, failure: document.getElementById("toast-message").textContent };
       }
       return null;`,
            'the Firefox Copy image result',
            15_000,
            value => !!value,
        );
        assertState(firefoxCopy.label === 'Copied', 'Firefox refused the Copy image clipboard write', firefoxCopy);
        // Only that write() resolved with an image/png item; the clipboard's
        // contents and the OS pasteboard are not read back here.

        // Export saves the flattened file under the title-derived name.
        const exportTitle = await driver.executeScript('return document.getElementById("photo-title").value') as string;
        await driver.findElement(By.id('export-image')).click();
        const { name: exported, bytes: exportedBytes } = await waitForImageDownload(downloadDir);
        const exportedSignature = exportedBytes.subarray(0, 4).toString('hex');
        const exportedOk = /-topo\.(png|jpg)$/.test(exported as string)
            && (exportedSignature === '89504e47' || exportedSignature.startsWith('ffd8'))
            && (exported as string).startsWith(exportTitle.trim().split(/\s+/)[0]);
        assertState(exportedOk, 'Firefox did not download the flattened topo under its title',
            { exported, exportTitle, bytes: exportedBytes.length });

        // The drawing tools, in Gecko's own pointer and SVG implementation. Every
        // assertion here is a behaviour a user reported broken, so a regression
        // must not be able to reach Firefox unnoticed.
        const overlay = await driver.findElement(By.id('photo-overlay'));
        const clickOverlay = async (x: number, y: number) => {
            // Firefox's requested window height includes browser chrome on Linux, so
            // the content viewport can be shorter than it is on macOS. Re-center the
            // drawing surface before every pointer action rather than relying on a
            // preceding tool-button click to leave the requested offset in bounds.
            await driver.executeScript(
                "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });",
                overlay,
            );
            await driver.actions({ bridge: true })
                .move({ origin: overlay, x, y }).click().perform();
        };
        // @ts-expect-error release.test.mts pins this signature; the argument is a WebElement.
        const clickEditorControl = async element => {
            await driver.executeScript(
                "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });",
                element,
            );
            await element.click();
        };

        await driver.findElement(By.css('[data-tool="route"]')).click();
        await clickOverlay(-140, 110);
        const firefoxRouteStart = await waitForScript<{ cx?: string; cy?: string }>(
            driver,
            `const dot = document.querySelector("#photo-overlay .route-preview-dot");
       return dot ? { cx: dot.getAttribute("cx"), cy: dot.getAttribute("cy") } : null;`,
            "the Firefox route's first point",
            5_000,
            value => !!value,
        );
        assertState(
            Number(firefoxRouteStart.cx) > 0 && Number(firefoxRouteStart.cy) > 0,
            "Firefox did not show the route's first point before the second click",
            firefoxRouteStart,
        );

        await clickOverlay(0, 0);
        await clickEditorControl(await driver.findElement(By.id('route-smooth')));
        await clickOverlay(140, -90);
        await clickEditorControl(await driver.findElement(By.id('finish-route')));

        // Symbols, placed back to back: the tool must stay armed, and opacity must
        // reach the painted group rather than only the inspector.
        await clickEditorControl(await driver.findElement(By.css('[data-tool="anchor"]')));
        await clickOverlay(-60, -60);
        await clickOverlay(60, 30);
        await driver.executeScript(`
      const slider = document.getElementById("object-opacity");
      slider.value = "40";
      slider.dispatchEvent(new Event("input", { bubbles: true }));`);

        const firefoxTopoState = await waitForScript<{
            armed?: string;
            curved: boolean;
            opacity?: string;
            smoothStillChecked: boolean;
            symbolsPainted: number;
        }>(
            driver,
            `const armed = document.querySelector('[data-tool][aria-pressed="true"]')?.dataset.tool;
       const route = document.querySelector('#photo-overlay g[data-bpb-object] path');
       const anchors = document.querySelectorAll("#photo-overlay g[data-bpb-object] circle");
       const dimmed = document.querySelector('#photo-overlay g[data-bpb-object][opacity]');
       if (!route || !dimmed) return null;
       return {
         armed,
         smoothStillChecked: document.getElementById("route-smooth").checked,
         curved: /C/.test(route.getAttribute("d") || ""),
         anchorShapes: anchors.length,
         opacity: dimmed.getAttribute("opacity"),
         symbolsPainted: document.querySelectorAll("[data-symbol] svg").length
       };`,
            'the Firefox topo tools',
            5_000,
            value => !!value,
        );
        assertState(
            firefoxTopoState.armed === 'anchor'
        && firefoxTopoState.smoothStillChecked === true
        && firefoxTopoState.curved === true
        && firefoxTopoState.opacity === '0.4'
        && firefoxTopoState.symbolsPainted === 5,
            'Firefox lost the armed tool, the smooth curve, an opacity, or the rail symbols',
            firefoxTopoState,
        );

        // The export boundary: Gecko rasterizes the marks this extension draws, and
        // the result stays readable rather than tainting the canvas. Only a browser
        // can answer this, and a silent failure here would surface as an upload
        // that never produces bytes.
        const firefoxExport = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const source = globalThis.document.getElementById('photo-overlay')!.cloneNode(true) as FixtureElement;
            for (const node of source.querySelectorAll<FixtureElement>('.route-preview, .vertex-handle')) node.remove();
            const width = Number(source.getAttribute('width'));
            const height = Number(source.getAttribute('height'));
            const markup = new globalThis.XMLSerializer().serializeToString(source);
            const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
            const image = new globalThis.Image();
            image.onload = () => {
                URL.revokeObjectURL(url);
                const canvas = globalThis.document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext('2d');
                context!.drawImage(image, 0, 0, width, height);
                let readable = false;
                try {
                    context!.getImageData(0, 0, 1, 1);
                    readable = true;
                } catch { readable = false; }
                canvas.toBlob(blob => done({
                    readable,
                    bytes: blob ? blob.size : 0,
                    naturalWidth: image.naturalWidth
                }), 'image/jpeg', 0.92);
            };
            image.onerror = () => {
                URL.revokeObjectURL(url);
                done({ readable: false, bytes: 0, naturalWidth: 0 });
            };
            image.src = url;
        }) as { readable: unknown; bytes: number; naturalWidth: number };
        assertState(
            firefoxExport.readable && firefoxExport.bytes > 0 && firefoxExport.naturalWidth > 0,
            'Firefox could not rasterize the topo overlay into an untainted canvas',
            firefoxExport,
        );

        // Project download and import, which is the only path back for an original
        // image after a profile is cleared.
        // Autosave is debounced, so poll the store the editor actually writes
        // rather than sampling it once and calling a slow tick a lost drawing.
        const readPhotoStore = () => driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const open = () => new Promise<IDBDatabase>(resolve => {
                const request = globalThis.indexedDB.open('betterPeakbaggerPhotos');
                request.onsuccess = () => resolve(request.result);
            });
            const all = (database: IDBDatabase, store: string) => new Promise<FixtureRow[]>(resolve => {
                const request = database.transaction(store).objectStore(store).getAll();
                request.onsuccess = () => resolve(request.result);
            });
            open().then(async database => {
                const [photos, projects, originals] = await Promise.all([
                    all(database, 'photos'), all(database, 'projects'), all(database, 'originals')
                ]);
                database.close();
                done({
                    localId: photos[0] ? photos[0].localId : null,
                    objects: projects[0] ? projects[0].objects.length : 0,
                    opacity: projects[0]
                        ? projects[0].objects.map((object: FixtureRow['objects'][number]) => object.style.opacity).sort()[0]
                        : null,
                    originalBytes: originals[0] && originals[0].blob ? originals[0].blob.size : 0
                });
            });
        });
        let firefoxRoundTrip: { objects: number; originalBytes: number; opacity: number } | null = null;
        try {
            await driver.wait(async () => {
                firefoxRoundTrip = await readPhotoStore() as typeof firefoxRoundTrip;
                return firefoxRoundTrip!.objects === 3 && firefoxRoundTrip!.originalBytes > 0;
            }, 10_000);
        } catch (error) {
            assertState(false,
                `Firefox did not autosave the drawn project and its original (${(error as Error).message})`,
                firefoxRoundTrip);
        }
        assertState(
            firefoxRoundTrip!.opacity === 0.4,
            'Firefox persisted the drawn marks without the opacity the user set',
            firefoxRoundTrip,
        );

        await driver.findElement(By.id('show-library')).click();
        // One script end to end: a Marionette sandbox is not guaranteed to carry a
        // global between calls, and splitting this made it look like a page bug.
        const firefoxImport = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const open = () => new Promise<IDBDatabase>(resolve => {
                const request = globalThis.indexedDB.open('betterPeakbaggerPhotos');
                request.onsuccess = () => resolve(request.result);
            });
            const one = (database: IDBDatabase, store: string, key: string) => new Promise<FixtureRow>(resolve => {
                const request = database.transaction(store).objectStore(store).get(key);
                request.onsuccess = () => resolve(request.result);
            });
            const allKeys = (database: IDBDatabase) => new Promise<string[]>(resolve => {
                const request = database.transaction('photos').objectStore('photos').getAllKeys();
                request.onsuccess = () => resolve(request.result as string[]);
            });
            const encoder = new TextEncoder();
            const table = new Uint32Array(256);
            for (let index = 0; index < 256; index++) {
                let value = index;
                for (let bit = 0; bit < 8; bit++) {
                    value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
                }
                table[index] = value >>> 0;
            }
            const crc32 = (bytes: Uint8Array) => {
                let value = 0xffffffff;
                for (const byte of bytes) value = table[(value ^ byte) & 0xff] ^ (value >>> 8);
                return (value ^ 0xffffffff) >>> 0;
            };
            // The same stored ZIP32 container photo-archive.js writes; the download
            // itself would need a file dialog this profile has no way to answer.
            const storedZip = (files: [string, Uint8Array][]) => {
                const locals = [];
                const centrals = [];
                let offset = 0;
                for (const [name, bytes] of files) {
                    const nameBytes = encoder.encode(name);
                    const crc = crc32(bytes);
                    const local = new DataView(new ArrayBuffer(30));
                    local.setUint32(0, 0x04034b50, true);
                    local.setUint16(4, 20, true);
                    local.setUint16(6, 0x0800, true);
                    local.setUint32(14, crc, true);
                    local.setUint32(18, bytes.length, true);
                    local.setUint32(22, bytes.length, true);
                    local.setUint16(26, nameBytes.length, true);
                    locals.push(new Uint8Array(local.buffer), nameBytes, bytes);
                    const central = new DataView(new ArrayBuffer(46));
                    central.setUint32(0, 0x02014b50, true);
                    central.setUint16(4, 20, true);
                    central.setUint16(6, 20, true);
                    central.setUint16(8, 0x0800, true);
                    central.setUint32(16, crc, true);
                    central.setUint32(20, bytes.length, true);
                    central.setUint32(24, bytes.length, true);
                    central.setUint16(28, nameBytes.length, true);
                    central.setUint32(42, offset, true);
                    centrals.push(new Uint8Array(central.buffer), nameBytes);
                    offset += 30 + nameBytes.length + bytes.length;
                }
                const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
                const end = new DataView(new ArrayBuffer(22));
                end.setUint32(0, 0x06054b50, true);
                end.setUint16(8, files.length, true);
                end.setUint16(10, files.length, true);
                end.setUint32(12, centralSize, true);
                end.setUint32(16, offset, true);
                return new Blob([...locals, ...centrals, new Uint8Array(end.buffer)] as BlobPart[],
                    { type: 'application/zip' });
            };

            open().then(async database => {
                const [localId] = await allKeys(database);
                const [photo, project, original] = await Promise.all([
                    one(database, 'photos', localId),
                    one(database, 'projects', localId),
                    one(database, 'originals', localId)
                ]);
                database.close();
                const buffer = await original.blob.arrayBuffer();
                const archive = storedZip([
                    ['project.json', encoder.encode(JSON.stringify(project, null, 2) + '\n')],
                    ['photo.json', encoder.encode(JSON.stringify(photo, null, 2) + '\n')],
                    ['original.png', new Uint8Array(buffer)]
                ]);
                // Wipe the local copies first, so the import has to reconstruct them:
                // that is the new-device case, not the duplicate case.
                const wipe = await open();
                await Promise.all(['photos', 'projects', 'originals', 'thumbnails'].map(store =>
                    new Promise<void>(resolve => {
                        const request = wipe.transaction(store, 'readwrite').objectStore(store).clear();
                        request.onsuccess = () => resolve();
                    })));
                wipe.close();
                const transfer = new globalThis.DataTransfer();
                transfer.items.add(new File([archive], 'topo.bpb-photo', { type: 'application/zip' }));
                const input = globalThis.document.getElementById('import-project');
                Object.defineProperty(input, 'files', { configurable: true, value: transfer.files });
                input!.dispatchEvent(new Event('change', { bubbles: true }));
                done({ localId, archiveBytes: archive.size });
            });
        }) as { archiveBytes: number };
        assertState(
            firefoxImport.archiveBytes > 0,
            'Firefox could not stage a project bundle',
            firefoxImport,
        );
        const firefoxImported = await waitForScript<{ cards: number; toast: string }>(
            driver,
            `const toast = document.getElementById("toast-message")?.textContent || "";
       if (!/Imported/.test(toast)) return null;
       return { toast, cards: document.querySelectorAll("#library-list .photo-card").length };`,
            'the Firefox project import',
            10_000,
            value => !!value,
        );
        assertState(
            firefoxImported.cards === 1 && !/new local draft/.test(firefoxImported.toast),
            'Firefox did not reunite an imported bundle with its own record',
            firefoxImported,
        );

        await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const open = () => new Promise<IDBDatabase>((resolve, reject) => {
                const request = globalThis.indexedDB.open('betterPeakbaggerPhotos');
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            open().then(database => {
                const read = database.transaction(['photos', 'thumbnails']);
                const photoRequest = read.objectStore('photos').getAll();
                const thumbnailRequest = read.objectStore('thumbnails').getAll();
                read.oncomplete = () => {
                    const photo = photoRequest.result[0];
                    const thumbnail = thumbnailRequest.result[0];
                    const write = database.transaction(['photos', 'thumbnails'], 'readwrite');
                    for (let index = 1; index <= 48; index += 1) {
                        const localId = `firefox-library-page-${String(index).padStart(2, '0')}`;
                        const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
                        write.objectStore('photos').put({
                            ...structuredClone(photo),
                            localId,
                            title: `Firefox library page ${String(index).padStart(2, '0')}`,
                            source: { ...photo.source, sha256: index.toString(16).padStart(64, '0') },
                            createdAt: timestamp,
                            updatedAt: timestamp,
                            assets: {
                                originalRetained: false,
                                projectRetained: false,
                                thumbnailRetained: true,
                            },
                        });
                        write.objectStore('thumbnails').put({ localId, blob: thumbnail.blob });
                    }
                    write.oncomplete = () => {
                        database.close();
                        done({ ok: true });
                    };
                    write.onerror = () => done({ ok: false, error: String(write.error) });
                    write.onabort = () => done({ ok: false, error: String(write.error) });
                };
                read.onerror = () => done({ ok: false, error: String(read.error) });
                read.onabort = () => done({ ok: false, error: String(read.error) });
            }, error => done({ ok: false, error: String(error) }));
        });
        await driver.get(photoUrl);
        const firefoxPagedLibrary = await waitForScript<{
            cards: number;
            pageStatus: string;
            previousDisabled: boolean;
            nextDisabled: boolean;
            paginationLeft: number;
            paginationRight: number;
            viewportWidth: number;
            horizontalOverflow: boolean;
        }>(
            driver,
            `const cards = document.querySelectorAll("#library-list .photo-card");
       const pagination = document.getElementById("library-pagination");
       if (cards.length !== 48 || pagination?.hidden) return null;
       const bounds = pagination.getBoundingClientRect();
       return {
         cards: cards.length,
         pageStatus: document.getElementById("library-page-status")?.textContent,
         previousDisabled: document.getElementById("library-previous")?.disabled,
         nextDisabled: document.getElementById("library-next")?.disabled,
         paginationLeft: bounds.left,
         paginationRight: bounds.right,
         viewportWidth: document.documentElement.clientWidth,
         horizontalOverflow:
           document.documentElement.scrollWidth > document.documentElement.clientWidth
       };`,
            'the Firefox paged photo library',
            5_000,
            value => !!value,
        );
        assertState(
            firefoxPagedLibrary.cards === 48
        && firefoxPagedLibrary.pageStatus === 'Page 1 of 2 · 49 photos'
        && firefoxPagedLibrary.previousDisabled === true
        && firefoxPagedLibrary.nextDisabled === false
        && firefoxPagedLibrary.paginationLeft >= 0
        && firefoxPagedLibrary.paginationRight <= firefoxPagedLibrary.viewportWidth
        && !firefoxPagedLibrary.horizontalOverflow,
            'Firefox did not render the first bounded photo-library page',
            firefoxPagedLibrary,
        );
        if (process.env.BPB_VERIFY_FIREFOX_PHOTO_LIBRARY_SCREENSHOT) {
            const screenshot = await driver.findElement(By.id('library-pagination')).takeScreenshot(true);
            await writeFile(process.env.BPB_VERIFY_FIREFOX_PHOTO_LIBRARY_SCREENSHOT, screenshot, 'base64');
        }

        const originalFirefoxRect = await driver.manage().window().getRect();
        await driver.manage().window().setRect({ width: 520, height: 800 });
        const firefoxNarrowLibrary = await driver.executeScript(`
      const pagination = document.getElementById("library-pagination");
      const bounds = pagination.getBoundingClientRect();
      return {
        cards: document.querySelectorAll("#library-list .photo-card").length,
        pageStatus: document.getElementById("library-page-status")?.textContent,
        paginationLeft: bounds.left,
        paginationRight: bounds.right,
        viewportWidth: document.documentElement.clientWidth,
        horizontalOverflow:
          document.documentElement.scrollWidth > document.documentElement.clientWidth
      };`) as { cards: number; pageStatus: string; paginationLeft: number; paginationRight: number; viewportWidth: number; horizontalOverflow: unknown };
        assertState(
            firefoxNarrowLibrary.cards === 48
        && firefoxNarrowLibrary.pageStatus === 'Page 1 of 2 · 49 photos'
        && firefoxNarrowLibrary.paginationLeft >= 0
        && firefoxNarrowLibrary.paginationRight <= firefoxNarrowLibrary.viewportWidth
        && !firefoxNarrowLibrary.horizontalOverflow,
            'Firefox narrow photo-library pagination overflowed',
            firefoxNarrowLibrary,
        );
        if (process.env.BPB_VERIFY_FIREFOX_PHOTO_LIBRARY_NARROW_SCREENSHOT) {
            const screenshot = await driver.findElement(By.id('library-pagination')).takeScreenshot(true);
            await writeFile(
                process.env.BPB_VERIFY_FIREFOX_PHOTO_LIBRARY_NARROW_SCREENSHOT,
                screenshot,
                'base64',
            );
        }
        await driver.findElement(By.id('library-next')).click();
        const firefoxSecondPage = await waitForScript<{ cards: number; previousDisabled: boolean; nextDisabled: boolean }>(
            driver,
            `const status = document.getElementById("library-page-status")?.textContent || "";
       if (status !== "Page 2 of 2 · 49 photos") return null;
       return {
         cards: document.querySelectorAll("#library-list .photo-card").length,
         previousDisabled: document.getElementById("library-previous")?.disabled,
         nextDisabled: document.getElementById("library-next")?.disabled
       };`,
            'the Firefox final photo-library page',
            5_000,
            value => !!value,
        );
        assertState(
            firefoxSecondPage.cards === 1
        && firefoxSecondPage.previousDisabled === false
        && firefoxSecondPage.nextDisabled === true,
            'Firefox did not navigate to the final photo-library page',
            firefoxSecondPage,
        );
        await driver.manage().window().setRect(originalFirefoxRect);

        // The guide, which is a packaged page of its own and paints its legend from
        // the renderer rather than from authored artwork.
        await driver.get(new URL('photos/guide.html', baseUrl).href);
        const firefoxGuide = await waitForScript<{ painted: number; horizontalOverflow: boolean }>(
            driver,
            `const painted = document.querySelectorAll(".guide-legend [data-symbol] svg").length;
       if (!painted) return null;
       return {
         painted,
         title: document.title,
         horizontalOverflow:
           document.documentElement.scrollWidth > document.documentElement.clientWidth
       };`,
            'the Firefox photo guide',
            5_000,
            value => !!value,
        );
        assertState(
            firefoxGuide.painted === 5 && !firefoxGuide.horizontalOverflow,
            'Firefox did not render the photo guide and its renderer-painted legend',
            firefoxGuide,
        );

        await driver.get(optionsUrl);

        await driver.executeAsyncScript((theme: string, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            const entries = Array.from({ length: 1500 }, (_, index) => ({
                cid: 100000 + index,
                name: index === 1498
                    ? 'Navigation Alpine Climber 1499'
                    : `Navigation Scale Climber ${String(index + 1).padStart(4, '0')}`,
                addedAt: index,
                source: index % 2 ? 'buddy' : 'manual',
            }));
            Promise.all([
                api.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: {
                    theme, enable3dMap: true, addReportCredit: true,
                    enableGithubBackup: true, favoritesSource: 'custom',
                } }).then(response => {
                    if (!response?.ok || response.settings?.enableGithubBackup !== true) {
                        throw new Error('Firefox backup fixture settings were not acknowledged');
                    }
                }),
                api.storage.local.set({
                    bpbGithubAuth: {
                        token: 'browser-verification-only',
                        repo: { owner: 'fixture', name: 'backup', branch: 'main', fullName: 'fixture/backup' },
                    },
                    bpbFavoriteClimbers: { schemaVersion: 1, entries },
                }),
            ]).then(() => done(true), error => done(String(error)));
        }, firefoxSunTheme);
        await driver.navigate().refresh();
        await waitForScript(
            driver,
            `return document.getElementById('theme')?.value === ${JSON.stringify(firefoxSunTheme)}
              && document.documentElement.dataset.bpbTheme === ${JSON.stringify(firefoxSunTheme)};`,
            'the persisted Firefox option',
        );
        // Exercise the compiled Units Svelte island across real Firefox
        // structured-clone messaging (SETTINGS_PATCH -> worker -> storage.sync).
        const readFirefoxSyncUnits = () => driver.executeAsyncScript((done: (result: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.sync.get('bpbSettings').then(
                (data: { bpbSettings?: Record<string, unknown> }) => done(data.bpbSettings ?? null),
                (error: unknown) => done({ error: String(error) }),
            );
        }) as Promise<Record<string, unknown> | null>;
        await driver.executeScript(() => {
            const select = document.getElementById('units') as HTMLSelectElement;
            select.value = 'metric';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(async () => (await readFirefoxSyncUnits())?.units === 'metric', {
            description: 'Firefox Units default change persisted through real worker IPC',
            timeoutMs: 10_000,
        });
        await waitForScript(
            driver,
            "return document.getElementById('unit-example-gpx')?.textContent === '20.0 km · 800 m ascent';",
            'Firefox Units metric example text',
        );
        await driver.findElement(By.css('#unit-customize summary')).click();
        await driver.executeScript(() => {
            const select = document.getElementById('distance-units') as HTMLSelectElement;
            select.value = 'imperial';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(async () => (await readFirefoxSyncUnits())?.distanceUnits === 'imperial', {
            description: 'Firefox Units override persisted through real worker IPC',
            timeoutMs: 10_000,
        });
        await waitForScript(
            driver,
            "return document.getElementById('unit-example-gpx')?.textContent === '12.4 mi · 800 m ascent';",
            'Firefox Units mixed example text',
        );
        await driver.findElement(By.id('unit-reset')).click();
        await waitForCondition(async () => (await readFirefoxSyncUnits())?.distanceUnits === 'default', {
            description: 'Firefox Units reset persisted through real worker IPC',
            timeoutMs: 10_000,
        });
        await waitForScript(
            driver,
            "return document.getElementById('unit-reset')?.disabled === true;",
            'Firefox Units reset button disabled after reset',
        );
        await driver.findElement(By.css('#unit-customize summary')).click();
        await driver.executeScript(() => {
            const select = document.getElementById('units') as HTMLSelectElement;
            select.value = 'auto';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(async () => (await readFirefoxSyncUnits())?.units === 'auto', {
            description: 'Firefox Units restored to auto',
            timeoutMs: 10_000,
        });
        // The custom-list workspace is its own page; drive it there for the list
        // checks, then return to Settings for the sidebar and backup checks.
        await driver.get(favoritesUrl);
        await waitForScript(
            driver,
            "return document.querySelectorAll('.favorite-item').length === 1500;",
            'the full Firefox favorite-climber scale list',
        );
        const fullFavoriteCount = await driver.findElement(By.id('favorites-count')).getText();
        await driver.findElement(By.id('favorites-search')).sendKeys('alpin clmber 1499');
        const fuzzyFavoriteSearch = await waitForScript<{ name: string }>(driver, `
      const rows = [...document.querySelectorAll(".favorite-item")];
      const count = document.getElementById("favorites-count")?.textContent || "";
      return rows.length === 1 && count === "1 of 1,500 favorites" ? {
        name: rows[0].querySelector(".favorite-name")?.textContent || "",
        count,
      } : false;
    `, 'the Firefox favorite-climber fuzzy search');
        assertState(
            fullFavoriteCount === '1,500 favorites'
        && fuzzyFavoriteSearch.name === 'Navigation Alpine Climber 1499',
            'Firefox did not report or fuzzy-filter the full favorite-climber list',
            { fullFavoriteCount, fuzzyFavoriteSearch },
        );
        await driver.executeScript(`
      const search = document.getElementById("favorites-search");
      search.value = "";
      search.dispatchEvent(new Event("input", { bubbles: true }));
    `);
        await waitForScript(
            driver,
            "return document.querySelectorAll('.favorite-item').length === 1500;",
            'the restored Firefox favorite-climber scale list',
        );

        const signedInBuddyUrl = 'https://www.peakbagger.com/report/report.aspx?r=b';
        await evaluatePageRealm(driver, `(() => {
      const url = ${JSON.stringify(signedInBuddyUrl)};
      const html = ${JSON.stringify(buddyListFixture)};
      const api = globalThis.browser || globalThis.chrome;
      const dialog = document.getElementById("favorites-mirror-confirmation");
      globalThis.__bpbNativeFetch = globalThis.fetch;
      dialog.dataset.verifyBuddyRequests = "0";
      globalThis.fetch = async (input, init) => {
        if (String(input) !== url) return globalThis.__bpbNativeFetch(input, init);
        dialog.dataset.verifyBuddyRequests = String(
          Number(dialog.dataset.verifyBuddyRequests) + 1,
        );
        return { status: 200, headers: {}, text: async () => html };
      };
      globalThis.__bpbNativeRuntimeSendMessage = api.runtime.sendMessage.bind(api.runtime);
      globalThis.__bpbHeldReplacement = null;
      dialog.dataset.verifyHeld = "false";
      dialog.dataset.verifyDismissals = "0";
      let wasHidden = dialog.hidden;
      globalThis.__bpbReplacementObserver = new MutationObserver(() => {
        if (dialog.hidden && !wasHidden) {
          dialog.dataset.verifyDismissals = String(
            Number(dialog.dataset.verifyDismissals) + 1,
          );
        }
        wasHidden = dialog.hidden;
      });
      globalThis.__bpbReplacementObserver.observe(dialog, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
      api.runtime.sendMessage = message => {
        if (message?.type !== "FAVORITES_MUTATE" || message.mutation?.kind !== "replace") {
          return globalThis.__bpbNativeRuntimeSendMessage(message);
        }
        return new Promise(resolve => {
          dialog.dataset.verifyHeld = "true";
          globalThis.__bpbHeldReplacement = resolve;
        });
      };
    })()`);
        await driver.findElement(By.css('.favorites-buddy-options summary')).click();
        await driver.findElement(By.id('favorites-mirror-buddies')).click();
        const addButtonHeight = await driver.executeScript("return document.getElementById('favorites-add-button').getBoundingClientRect().height;") as FixtureRecord;
        assertState((addButtonHeight as unknown as number) >= 32 && (addButtonHeight as unknown as number) <= 36,
            'Firefox Add action must stay compact on one line instead of wrapping each letter', { addButtonHeight });
        const mirrorPreview = await waitForScript<{ visible: boolean; requests: number }>(driver, `
      const dialog = document.getElementById("favorites-mirror-confirmation");
      const status = document.getElementById("favorites-import-status")?.textContent || "";
      return !dialog.hidden
        ? { visible: true, requests: Number(dialog.dataset.verifyBuddyRequests) }
        : status && !/Loading your Buddy List/.test(status)
          ? { visible: false, status, requests: Number(dialog.dataset.verifyBuddyRequests) }
          : false;
    `, 'the Firefox Buddy replacement preview');
        assertState(
            mirrorPreview.visible && mirrorPreview.requests === 1,
            'Firefox did not load one Buddy report into the replacement confirmation',
            mirrorPreview,
        );
        const reviewedReplacement = await driver.executeScript(
            "return document.getElementById('favorites-mirror-confirmation-detail').textContent;",
        );
        await driver.findElement(By.id('favorites-mirror-confirm')).click();
        const replacementBusy = await waitForScript<{
            focused: string;
            busy: string;
            confirmDisabled: boolean;
            cancelDisabled: boolean;
        }>(driver, `
      const dialog = document.getElementById("favorites-mirror-confirmation");
      const confirm = document.getElementById("favorites-mirror-confirm");
      const cancel = document.getElementById("favorites-mirror-cancel");
      return dialog?.getAttribute("aria-busy") === "true"
        && document.activeElement === dialog
        && confirm?.disabled
        && cancel?.disabled
        && dialog.dataset.verifyHeld === "true"
        ? {
            focused: document.activeElement.id,
            busy: dialog.getAttribute("aria-busy"),
            confirmDisabled: confirm.disabled,
            cancelDisabled: cancel.disabled,
          }
        : false;
    `, 'the Firefox Buddy replacement busy state');
        assertState(
            replacementBusy.focused === 'favorites-mirror-confirmation'
        && replacementBusy.busy === 'true'
        && replacementBusy.confirmDisabled
        && replacementBusy.cancelDisabled,
            'Firefox did not keep deliberate focus inside the busy replacement dialog',
            replacementBusy,
        );
        const busyStayedOpen = await driver.executeScript(`
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      document.getElementById("favorites-mirror-cancel")
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const dialog = document.getElementById("favorites-mirror-confirmation");
      return !dialog.hidden && dialog.getAttribute("aria-busy") === "true";
    `);
        assertState(busyStayedOpen, 'Firefox dismissed an in-progress Buddy replacement');
        await evaluatePageRealm(driver, `
      globalThis.__bpbHeldReplacement({
        ok: false,
        error: { code: "unavailable", message: "browser verification failure" },
      });
      globalThis.__bpbHeldReplacement = null;
      document.getElementById("favorites-mirror-confirmation").dataset.verifyHeld = "false";
    `);
        const retryableReplacement = await waitForScript<{
            hidden: boolean;
            focused: string;
            confirmDisabled: boolean;
            cancelDisabled: boolean;
            impactMatches: boolean;
            dismissals: number;
        }>(driver, `
      const dialog = document.getElementById("favorites-mirror-confirmation");
      const confirm = document.getElementById("favorites-mirror-confirm");
      const cancel = document.getElementById("favorites-mirror-cancel");
      return dialog.dataset.verifyHeld === "false" && !dialog.hasAttribute("aria-busy")
        ? {
            hidden: dialog.hidden,
            focused: document.activeElement?.id || "",
            confirmDisabled: confirm.disabled,
            cancelDisabled: cancel.disabled,
            impactMatches:
              document.getElementById("favorites-mirror-confirmation-detail")?.textContent
                === ${JSON.stringify(reviewedReplacement)},
            dismissals: Number(dialog.dataset.verifyDismissals),
          }
        : false;
    `, 'the retryable Firefox Buddy replacement');
        assertState(
            !retryableReplacement.hidden
        && retryableReplacement.focused === 'favorites-mirror-confirm'
        && !retryableReplacement.confirmDisabled
        && !retryableReplacement.cancelDisabled
        && retryableReplacement.impactMatches
        && retryableReplacement.dismissals === 0,
            'Firefox did not retain the reviewed Buddy replacement after failure',
            retryableReplacement,
        );
        await evaluatePageRealm(driver, `
      const api = globalThis.browser || globalThis.chrome;
      api.runtime.sendMessage = globalThis.__bpbNativeRuntimeSendMessage;
    `);
        const buddyRequestsBeforeRetry = await driver.executeScript(
            "return Number(document.getElementById('favorites-mirror-confirmation').dataset.verifyBuddyRequests);",
        );
        await driver.findElement(By.id('favorites-mirror-confirm')).click();
        const mirrorApplied = await waitForScript<{ dismissals: number; buddyRequests: number }>(driver, `
      const api = globalThis.browser || globalThis.chrome;
      return api.storage.local.get("bpbFavoriteClimbers").then(({ bpbFavoriteClimbers }) => {
        const status = document.getElementById("favorites-import-status")?.textContent || "";
        return bpbFavoriteClimbers?.entries?.length === 6
          && document.getElementById("favorites-mirror-confirmation")?.hidden
          && /Mirror complete: 6 added, 1500 removed/.test(status)
          ? {
              dismissals: Number(
                document.getElementById("favorites-mirror-confirmation").dataset.verifyDismissals
              ),
              buddyRequests: Number(
                document.getElementById("favorites-mirror-confirmation").dataset.verifyBuddyRequests
              ),
            }
          : false;
      });
    `, 'the retried Firefox Buddy replacement');
        assertState(
            mirrorApplied.dismissals === 1
        && mirrorApplied.buddyRequests === buddyRequestsBeforeRetry,
            'Firefox reloaded or repeatedly dismissed the retried Buddy replacement',
            { buddyRequestsBeforeRetry, mirrorApplied },
        );
        await evaluatePageRealm(driver, `
      globalThis.__bpbReplacementObserver.disconnect();
      globalThis.fetch = globalThis.__bpbNativeFetch;
    `);

        // Back to Settings for the sidebar scroll-spy. The workspace list moved off
        // this page, but the page stays tall enough (map, backup, about) to exercise
        // an instant long-distance jump to the drafts anchor.
        await driver.get(optionsUrl);
        await waitForScript(
            driver,
            "return !!document.querySelector('.side-nav a[href=\"#drafts\"]') && !!document.getElementById('drafts');",
            'the Firefox settings sidebar and drafts anchor',
        );

        const longDistanceBefore = await driver.executeScript(`
      const content = document.querySelector(".content");
      const target = document.getElementById("drafts");
      const previousBehavior = content.style.scrollBehavior;
      content.style.scrollBehavior = "auto";
      content.scrollTop = 0;
      void content.scrollTop;
      if (previousBehavior) content.style.scrollBehavior = previousBehavior;
      else content.style.removeProperty("scroll-behavior");

      const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
      const distance = () => target.getBoundingClientRect().top
        - content.getBoundingClientRect().top - margin;
      return {
        distance: distance(),
        viewportHeight: content.clientHeight,
      };
    `) as { distance: unknown; viewportHeight: unknown };
        await driver.findElement(By.css('.side-nav a[href="#drafts"]')).click();
        const longDistanceAfter = await waitForScript<{
            distance: number;
            scrollTop: number;
            hash: string;
            ready: boolean;
        }>(driver, `
      const content = document.querySelector(".content");
      const target = document.getElementById("drafts");
      const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
      const state = {
        distance: target.getBoundingClientRect().top
          - content.getBoundingClientRect().top - margin,
        scrollTop: content.scrollTop,
        hash: location.hash,
      };
      return {
        ...state,
        ready: Math.abs(state.distance) <= 2
          && state.scrollTop > 0
          && state.hash === "#drafts",
      };
    `, 'the instant Firefox long-distance settings navigation', 15_000,
        state => state?.ready);
        const longDistanceNavigation = {
            before: longDistanceBefore.distance,
            after: longDistanceAfter.distance,
            viewportHeight: longDistanceBefore.viewportHeight,
            scrollTop: longDistanceAfter.scrollTop,
            hash: longDistanceAfter.hash,
        };
        assertState(
            (longDistanceNavigation.before as number) > Math.min((longDistanceNavigation.viewportHeight as number) * 2, 1200)
        && Math.abs(longDistanceNavigation.after) <= 2
        && longDistanceNavigation.scrollTop > 0
        && longDistanceNavigation.hash === '#drafts',
            'the Firefox settings sidebar did not make long-distance navigation instant',
            longDistanceNavigation,
        );

        const favoriteSettingsUrl = await driver.getCurrentUrl();
        const favoritePreparation = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            Promise.all([
                api.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: {
                    favoritesSource: 'custom', removeFavoriteWhenBuddyRemoved: false,
                } }).then(result => { if (!result?.ok) throw new Error('Favorite settings patch failed'); }),
                api.storage.local.set({
                    bpbFavoriteClimbers: { schemaVersion: 1, entries: [] },
                }),
            ]).then(() => done(true), error => done(String(error)));
        });
        assertState(favoritePreparation === true, 'Firefox custom favorites preparation failed', favoritePreparation);
        const buddyMutationBaseline = { ...fixture.requests };
        const otherClimberUrl = `https://${fixtureHost}:${fixture.port}/climber/climber.aspx?cid=900002`;
        const waitForBuddyAdditionReady = () => waitForScript<{ ready: boolean }>(driver, `
      const native = document.getElementById("BuddyButton");
      const favorite = document.getElementById("bpb-climber-favorite");
      const state = {
        value: native?.value,
        decorated: native?.classList.contains("bpb-native-buddy-action"),
        blocked: native?.getAttribute("aria-disabled"),
        disabled: native?.disabled,
        favorite: favorite?.textContent,
      };
      return { ...state, ready: /^Add\\b/.test(state.value || "")
        && state.decorated && state.blocked !== "true" && !state.disabled && !!favorite };
    `, 'the enabled Firefox Buddy addition', 15_000, state => state?.ready);
        await driver.get(otherClimberUrl);
        await driver.wait(until.elementLocated(By.id('BuddyButton')), 10_000);
        await driver.wait(until.elementLocated(By.id('bpb-climber-favorite')), 10_000).catch(async error => {
            const state = await driver.executeScript(`return {
                    title: document.title, url: location.href,
                    heading: document.querySelector('#TitleLabel h1')?.textContent,
                    account: [...document.querySelectorAll('a')].filter(a => /^(My Home Page|My Ascents|Add Ascent)$/.test(a.textContent.trim()))
                        .map(a => ({ label: a.textContent, href: a.href })),
                    styleLoaded: !!document.getElementById('bpb-climber-favorite-style'),
                    body: document.body.innerText.slice(0, 1500),
                };`) as { console: unknown; settings: unknown };
            await driver.setContext(firefox.Context.CHROME);
            try {
                state.console = await driver.executeScript(`return Services.console.getMessageArray()
                  .map(message => message.message).filter(message => /moz-extension:|climber-favorite|TypeError|ReferenceError/.test(message)).slice(-20);`);
            } finally { await driver.setContext(firefox.Context.CONTENT); }
            try {
                await driver.get(favoriteSettingsUrl);
                state.settings = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
                    const api = globalThis.browser || globalThis.chrome;
                    if (!api?.storage) return done({ error: 'Extension settings API unavailable', url: location.href });
                    api.storage.sync.get('bpbSettings').then(result => done(result.bpbSettings), failure => done({ error: String(failure) }));
                });
            } catch (diagnosticError) { state.settings = { error: String(diagnosticError) }; }
            throw new Error(`Firefox favorite control did not mount: ${JSON.stringify(state)}`, { cause: error });
        });
        await waitForBuddyAdditionReady();
        const waitForBuddyStorage = async (
            description: string,
            predicate: (snapshot: {
                favorites: { entries?: { cid: number; source?: string }[] } | undefined;
                cache: { entries?: { cid: number }[] } | undefined;
            }) => boolean,
        ) => {
            const climberHandle = await driver!.getWindowHandle();
            await driver!.switchTo().newWindow('tab');
            try {
                await driver!.get(favoriteSettingsUrl);
                await driver!.wait(async () => {
                    const snapshot = await driver!.executeAsyncScript((done: (result?: unknown) => void) => {
                        const api = globalThis.browser || globalThis.chrome;
                        api.storage.local.get(['bpbFavoriteClimbers', 'bpbBuddyCache'])
                            .then(result => done({
                                favorites: result.bpbFavoriteClimbers,
                                cache: result.bpbBuddyCache,
                            }), failure => done({ error: String(failure) }));
                    }) as {
                        favorites?: { entries?: { cid: number; source?: string }[] };
                        cache?: { entries?: { cid: number }[] };
                        error?: string;
                    };
                    if (snapshot.error) throw new Error(snapshot.error);
                    return predicate({ favorites: snapshot.favorites, cache: snapshot.cache });
                }, 15_000, description);
            } finally {
                await driver!.close();
                await driver!.switchTo().window(climberHandle);
            }
        };
        const waitForBuddyRequests = (count: number, description: string) => driver!.wait(() =>
            fixture!.requests.buddyMutations - buddyMutationBaseline.buddyMutations >= count
                && fixture!.requests.buddyReports - buddyMutationBaseline.buddyReports >= count,
        15_000, description);
        await driver.findElement(By.id('BuddyButton')).click();
        const buddyAdded = await waitForScript<{ favorite?: string }>(driver, `
      const nativeButton = document.getElementById("BuddyButton");
      const favorite = document.getElementById("bpb-climber-favorite");
      return /^Remove\\b/.test(nativeButton?.value || "") && favorite?.textContent === "★" ? {
        native: nativeButton.value,
        favorite: favorite.textContent,
      } : false;
    `, 'the confirmed Firefox Buddy addition');
        await waitForBuddyRequests(1, 'the initial Firefox Buddy addition refresh');
        await waitForBuddyStorage(
            'the initial Firefox Buddy addition cache and favorite',
            ({ favorites, cache }) => Boolean(
                favorites?.entries?.some(entry => entry.cid === 900002 && entry.source === 'buddy')
                && cache?.entries?.some(entry => entry.cid === 900002),
            ),
        );
        await driver.findElement(By.id('BuddyButton')).click();
        const removalPreserved = await waitForScript(driver, `
      const nativeButton = document.getElementById("BuddyButton");
      const favorite = document.getElementById("bpb-climber-favorite");
      return /^Add\\b/.test(nativeButton?.value || "") && favorite?.textContent === "★";
    `, 'the default Firefox Buddy removal policy');
        await waitForBuddyRequests(2, 'the default Firefox Buddy removal refresh');
        await waitForBuddyStorage(
            'the default Firefox Buddy removal cache refresh and preserved favorite',
            ({ favorites, cache }) => Boolean(
                favorites?.entries?.some(entry => entry.cid === 900002)
                && cache?.entries && !cache.entries.some(entry => entry.cid === 900002),
            ),
        );
        assertState(
            buddyAdded.favorite === '★' && removalPreserved,
            'Firefox did not add a confirmed Buddy or preserve the favorite on default removal',
            { buddyAdded, removalPreserved },
        );

        // The "Keep Buddy removals in sync" toggle lives on the favorites page.
        await driver.get(favoritesUrl);
        // The custom panel holding this control stays hidden until settings load.
        const buddyOptionsSummary = await driver.findElement(By.css('.favorites-buddy-options summary'));
        await driver.wait(until.elementIsVisible(buddyOptionsSummary), 10_000);
        if (!await driver.executeScript("return document.querySelector('.favorites-buddy-options').open")) {
            await buddyOptionsSummary.click();
        }
        const removeWithBuddy = await driver.findElement(By.id('favorites-remove-with-buddy'));
        assertState(!(await removeWithBuddy.isSelected()),
            'Firefox rendered destructive Buddy removal sync on by default');
        await removeWithBuddy.click();
        const removalPreferenceSaved = await driver.wait(() => driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.sync.get('bpbSettings')
                .then(({ bpbSettings }: { bpbSettings?: FixtureRecord }) => done(bpbSettings?.removeFavoriteWhenBuddyRemoved === true));
        }), 5_000, 'Firefox Buddy-removal preference to persist');
        assertState(removalPreferenceSaved, 'Firefox did not persist the Buddy removal preference');
        await driver.get(otherClimberUrl);
        await driver.wait(until.elementLocated(By.id('BuddyButton')), 10_000);
        await waitForBuddyAdditionReady();
        await driver.findElement(By.id('BuddyButton')).click();
        await waitForScript(driver, `
      return /^Remove\\b/.test(document.getElementById("BuddyButton")?.value || "")
        && document.getElementById("bpb-climber-favorite")?.textContent === "★";
    `, 'the second confirmed Firefox Buddy addition');
        await waitForBuddyRequests(3, 'the opt-in Firefox Buddy addition refresh');
        await waitForBuddyStorage(
            'the opt-in Firefox Buddy addition cache and favorite',
            ({ favorites, cache }) => Boolean(
                favorites?.entries?.some(entry => entry.cid === 900002)
                && cache?.entries?.some(entry => entry.cid === 900002),
            ),
        );
        await driver.findElement(By.id('BuddyButton')).click();
        const removalSynced = await waitForScript(driver, `
      return /^Add\\b/.test(document.getElementById("BuddyButton")?.value || "")
        && document.getElementById("bpb-climber-favorite")?.textContent === "☆";
    `, 'the opted-in Firefox Buddy removal policy');
        await waitForBuddyRequests(4, 'the opt-in Firefox Buddy removal refresh');
        await waitForBuddyStorage(
            'the opt-in Firefox Buddy removal cache and favorite removal',
            ({ favorites, cache }) => Boolean(
                favorites?.entries && !favorites.entries.some(entry => entry.cid === 900002)
                && cache?.entries && !cache.entries.some(entry => entry.cid === 900002),
            ),
        );
        assertState(
            removalSynced
        && fixture.requests.buddyMutations - buddyMutationBaseline.buddyMutations === 4
        && fixture.requests.buddyReports - buddyMutationBaseline.buddyReports === 4,
            'Firefox Buddy mutation sync did not issue one confirmed refresh per native action',
            { before: buddyMutationBaseline, after: fixture.requests, removalSynced },
        );

        await verifyClimberMembership({
            evaluate: (fn: (...values: never[]) => unknown) => driver.executeScript(webdriverScript(fn)),
            wait: (fn: (...values: never[]) => unknown) => waitForPageFunction(driver, fn, 'Firefox climber membership'),
            click: async (selector: string) => driver.findElement(By.css(selector)).click(),
            key: async (selector: string) => driver.findElement(By.css(selector)).sendKeys(Key.ENTER),
            resize: (width: number, height: number) => driver.manage().window().setRect({ width, height }),
            mutations: () => fixture.requests.buddyMutations,
            screenshot: process.env.BPB_VERIFY_MEMBERSHIP_SCREENSHOT_DIR ? async (name: string) => writeFile(
                path.join(process.env.BPB_VERIFY_MEMBERSHIP_SCREENSHOT_DIR as string, `firefox-${name}.png`),
                await driver.takeScreenshot(), 'base64') : null,
        });
        await driver.get(`${otherClimberUrl}&hover=1`);
        if (process.env.BPB_VERIFY_CLIMBER_CLOSE_PROBE === '1') {
            // Observe the actual close call in the same isolated world as the
            // unchanged package. MAIN-world prototypes cannot see those setters.
            const hoverHandle = await driver.getWindowHandle();
            const hoverUrl = await driver.getCurrentUrl();
            await driver.switchTo().newWindow('tab');
            try {
                await driver.get(optionsUrl);
                const injected = await driver.executeAsyncScript(`
                    const url = arguments[0], done = arguments[1];
                    const api = globalThis.browser || globalThis.chrome;
                    api.tabs.query({}).then(async tabs => {
                        const tab = tabs.find(tab => tab.url === url);
                        if (!tab) throw new Error('No exact hover fixture tab');
                        const result = await api.scripting.executeScript({ target: { tabId: tab.id },
                            func: (${installClimberCardCloseProbe.toString()}) });
                        done({ ok: result[0]?.result === true });
                    }).catch(error => done({ error: String(error) }));
                `, hoverUrl) as { ok: unknown };
                assertState(injected.ok, 'Firefox close diagnostics did not install', injected);
            } finally {
                await driver.close();
                await driver.switchTo().window(hoverHandle);
            }
        }
        await withFirefoxContentViewport(driver, async () => {
            await verifyClimberHoverCard({
                evaluate: (fn: (...values: never[]) => unknown) => driver.executeScript(webdriverScript(fn)),
                wait: (fn: (...values: never[]) => unknown) => waitForPageFunction(driver, fn, 'Firefox climber hover card'),
                click: (selector: string) => driver.findElement(By.css(selector)).click(),
                hover: async (selector: string) => driver.actions().move({ origin: await driver.findElement(By.css(selector)) }).perform(),
                key: (selector: string, value: 'Escape' | 'Tab' | 'Enter') => driver.findElement(By.css(selector)).sendKeys(
                    { Escape: Key.ESCAPE, Tab: Key.TAB, Enter: Key.ENTER }[value]),
                // Firefox's window-size floor cannot establish a 320px viewport.
                resize: (width: number, height: number) => setContentViewport(driver, { width, height }),
                screenshot: process.env.BPB_VERIFY_HOVER_CARD_SCREENSHOT_DIR ? async (name: string) => writeFile(
                    path.join(process.env.BPB_VERIFY_HOVER_CARD_SCREENSHOT_DIR as string, `firefox-${name}.png`),
                    await driver.takeScreenshot(), 'base64') : null,
            });
        });

        await driver.get(optionsUrl);
        await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.sync.get('bpbSettings').then(({ bpbSettings = {} }: { bpbSettings?: Record<string, string> }) => Promise.all([
                api.storage.sync.set({
                    bpbSettings: {
                        ...bpbSettings,
                        favoritesSource: 'buddies',
                        removeFavoriteWhenBuddyRemoved: false,
                    },
                }),
                api.storage.local.set({
                    bpbFavoriteClimbers: { schemaVersion: 1, entries: [] },
                }),
            ])).then(() => done(true), error => done(String(error)));
        });

        await driver.get(
            `https://${fixtureHost}:${fixture.port}/climber/ascent.aspx?aid=1`,
        );
        const surfaceState = await waitForScript<{ theme: string | null; ready: boolean }>(driver, `
      const state = {
        origin: location.origin,
        theme: document.documentElement.getAttribute("data-bpb-theme"),
        analyzer: Boolean(document.getElementById("bpb-gpx-analysis")),
        stats: document.querySelector("#bpb-gpx-analysis div")?.textContent || "",
        sun: (() => {
          const panel = document.getElementById("bpb-gpx-analysis");
          const coordinates = panel?.querySelector(".bpb-gpx-coordinate-controls");
          const calculator = panel?.querySelector(".bpb-sun-calculator");
          const legend = panel?.querySelector("#bpb-gpx-chart-legend");
          const canvasContainer = panel?.querySelector("canvas")?.parentElement;
          return {
            exists: Boolean(calculator),
            noDateInput: !calculator?.querySelector('input[type="date"]'),
            collapsed: calculator?.querySelector(".bpb-sun-calculator__panel")?.hidden === true,
            summary: calculator?.querySelector(".bpb-sun-calculator__summary")?.textContent || "",
            events: calculator?.querySelector(".bpb-sun-calculator__header-events")?.textContent || "",
            disabled: calculator?.querySelector(".bpb-sun-calculator__toggle")?.disabled === true,
            placed: Boolean(legend?.compareDocumentPosition(canvasContainer) & Node.DOCUMENT_POSITION_FOLLOWING)
              && Boolean(canvasContainer?.compareDocumentPosition(coordinates) & Node.DOCUMENT_POSITION_FOLLOWING)
              && Boolean(coordinates?.compareDocumentPosition(calculator) & Node.DOCUMENT_POSITION_FOLLOWING),
            borderStyle: calculator ? getComputedStyle(calculator).borderStyle : null,
          };
        })(),
        chart: (${readAnalyzerChartState.toString()})(),
      };
      return {
        ...state,
        ready: state.analyzer
          && /Interactive Stats: 17\\.53 miles \\| 5735 ft gain \\| Time: 36h 20m/.test(state.stats)
          && /Adjusted GPX metrics \\(raw GPX \\+15824 ft gain\\)/.test(state.stats)
          && state.chart?.labels?.join("|") === "Elevation by Distance|Elevation by Time"
          && state.chart?.pointCounts?.every(count => count <= state.chart.pointBudget && count >= 2)
          && state.chart?.breakCounts?.join("|") === "0|0"
          && state.chart?.animation === false
          && state.sun.exists && state.sun.noDateInput && state.sun.collapsed
          && !state.sun.disabled && /Trailhead/.test(state.sun.summary)
          && /Sunrise.*\\d{2}:\\d{2} AM.*Sunset.*\\d{2}:\\d{2} PM/.test(state.sun.events)
          && state.sun.placed && state.sun.borderStyle === "solid",
      };
    `, 'the Firefox MAIN-world analyzer stats', 15_000, state => state?.ready);
        if (surfaceState.theme === null) {
            throw new Error('Firefox isolated-world theme bundle did not initialize');
        }
        const unitFocusState = await driver.executeScript(`
      const control = document.getElementById('bpb-gpx-units');
      control?.focus();
      const style = control && getComputedStyle(control);
      return {
        focused: document.activeElement === control,
        outlineStyle: style?.outlineStyle,
        outlineWidth: style?.outlineWidth,
        outlineOffset: style?.outlineOffset,
      };
    `) as { focused: unknown; outlineStyle: string; outlineWidth: string; outlineOffset: string };
        assertState(unitFocusState.focused && unitFocusState.outlineStyle === 'solid'
            && unitFocusState.outlineWidth === '3px' && unitFocusState.outlineOffset === '2px',
        'Firefox unit selector lacks a non-color focus indicator', unitFocusState);
        const segmentReturnHandle = await driver.getWindowHandle();
        await driver.switchTo().newWindow('tab');
        try {
            await verifyGpxSegments({
                navigate: () => driver.get(`https://${fixtureHost}:${fixture.port}/climber/ascent.aspx?aid=analyzer-suspect`),
                evaluate: (fn: (...values: never[]) => unknown) => driver.executeScript(webdriverScript(fn)),
                resize: (width: number, height: number) => setContentViewport(driver, { width, height }),
                click: (selector: string) => driver.findElement(By.css(selector)).click(),
                press: async (selector: string, key: string) => {
                    const element = await driver.findElement(By.css(selector));
                    await driver.executeScript('arguments[0].focus()', element);
                    await element.sendKeys(key === 'Enter' ? Key.ENTER : Key.ARROW_RIGHT);
                },
                wait: (fn: (...values: never[]) => unknown) => waitForPageFunction(driver, fn, 'Firefox segment interpretation'),
                screenshot: process.env.BPB_VERIFY_FIREFOX_GPX_SEGMENTS_SCREENSHOT ? (name: string) => writeElementScreenshot(
                    driver, '#bpb-gpx-analysis', `${process.env.BPB_VERIFY_FIREFOX_GPX_SEGMENTS_SCREENSHOT}.${name}.png`,
                ) : null,
            });
        } finally {
            await driver.close();
            await driver.switchTo().window(segmentReturnHandle);
            await driver.manage().window().setRect(verificationViewport);
        }
        const analyzerHandle = await driver.getWindowHandle();
        await driver.switchTo().newWindow('tab');
        await driver.manage().window().setRect({ width: 520, height: 760 });
        const scaleStarted = Date.now();
        await driver.get(
            `https://${fixtureHost}:${fixture.port}/climber/ascent.aspx?aid=analyzer-scale`,
        );
        const narrowScaleState = await waitForPageFunction(
            driver,
            readScaleChartState,
            'the 20,000-point narrow Firefox analyzer',
            30_000,
        );
        const initialScaleLatencyMs = Date.now() - scaleStarted;
        assertState(narrowScaleState.animation === false
            && narrowScaleState.sourceIndexes.includes(0)
            && narrowScaleState.sourceIndexes.includes(19_999)
            && narrowScaleState.rawElevations.includes(200)
            && narrowScaleState.rawElevations.includes(3_000)
            && initialScaleLatencyMs < 15_000,
        'Firefox lost scale-chart endpoints/extrema or exceeded the initial bound', {
            initialScaleLatencyMs, narrowScaleState,
        });
        await driver.executeScript(`
      window.__bpbScaleChart = globalThis.Chart.getChart(
        document.querySelector('#bpb-gpx-analysis canvas'));
      window.__bpbScaleFrameGaps = [];
      let previous = 0;
      const record = now => {
        if (previous) window.__bpbScaleFrameGaps.push(now - previous);
        previous = now;
        requestAnimationFrame(record);
      };
      requestAnimationFrame(record);
    `);
        await driver.findElement(By.css('#bpb-gpx-analysis canvas')).sendKeys(Key.ARROW_RIGHT);
        const narrowScaleSelection = await driver.executeScript(`
      return {
        selected: document.getElementById('bpb-gpx-coordinate-status')?.textContent || '',
        sun: document.querySelector('.bpb-sun-calculator__summary')?.textContent || '',
      };
    `) as { selected: unknown; sun: unknown };
        const resizeStarted = Date.now();
        await driver.manage().window().setRect({ width: 1100, height: 760 });
        const wideScaleState = await waitForScript<{ sameChart: boolean; selected: string; maxFrameGapMs: number }>(driver, `
      const canvas = document.querySelector('#bpb-gpx-analysis canvas');
      const chart = canvas ? globalThis.Chart?.getChart?.(canvas) : null;
      const count = chart?.data?.datasets?.[0]?.data?.filter(point => point?._raw).length || 0;
      if (count <= ${JSON.stringify(narrowScaleState.pointCounts[0])}) return false;
      return {
        count,
        sameChart: chart === window.__bpbScaleChart,
        selected: document.getElementById('bpb-gpx-coordinate-status')?.textContent || '',
        maxFrameGapMs: Math.max(0, ...window.__bpbScaleFrameGaps),
      };
    `, 'the wider Firefox scale chart', 5_000);
        const resizeLatencyMs = Date.now() - resizeStarted;
        assertState(/Selected point 1 of /.test(narrowScaleSelection.selected as string)
            && /°/.test(narrowScaleSelection.sun as string)
            && wideScaleState.sameChart
            && /Selected point 1 of /.test(wideScaleState.selected)
            && resizeLatencyMs < 1_000
            && wideScaleState.maxFrameGapMs < 1_000,
        'Firefox lost scale-chart interaction/selection or exceeded the resize bound', {
            narrowScaleSelection, resizeLatencyMs, wideScaleState,
        });
        await driver.close();
        await driver.switchTo().window(analyzerHandle);
        await driver.manage().window().setRect(verificationViewport);
        await driver.executeScript(`
      window.__bpbSettingsPushes = [];
      window.addEventListener('message', event => {
        if (event.source === window && event.data?.__bpb === true
            && event.data?.dir === 'toPage' && event.data?.kind === 'push') {
          window.__bpbSettingsPushes.push(event.data);
        }
      });
    `);
        await driver.switchTo().newWindow('tab');
        const settingsProbeHandle = await driver.getWindowHandle();
        await driver.get(optionsUrl);
        const crossTabSettings = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.sync.get('bpbSettings').then(({ bpbSettings = {} }: { bpbSettings?: Record<string, string> }) => {
                const original = bpbSettings.mapRouteColor || '#2457a7';
                const changed = original.toLowerCase() === '#347a3f' ? '#7a3f34' : '#347a3f';
                return api.storage.sync.set({
                    bpbSettings: { ...bpbSettings, mapRouteColor: changed },
                }).then(() => done({ original, changed }));
            }).catch(error => done({ error: String(error) }));
        }) as { error: unknown; changed: unknown; original: unknown };
        assertState(!crossTabSettings?.error,
            'Firefox could not issue the cross-tab settings update', crossTabSettings);
        await driver.switchTo().window(analyzerHandle);
        const crossTabBridgeState = await waitForScript<{
            snapshotRevision: number;
            throughRequestId: number;
            metadataInSettings: boolean;
        }>(driver, `
      const expected = ${JSON.stringify(crossTabSettings.changed)};
      const control = document.getElementById('bpb-map-route-color');
      const push = window.__bpbSettingsPushes?.find(message =>
        message.settings?.mapRouteColor === expected);
      return control?.value === expected && push ? {
        control: control.value,
        snapshotRevision: push.snapshotRevision,
        throughRequestId: push.throughRequestId,
        metadataInSettings: 'snapshotRevision' in push.settings
          || 'throughRequestId' in push.settings,
      } : false;
    `, 'the ordered Firefox cross-tab settings push');
        assertState(Number.isSafeInteger(crossTabBridgeState.snapshotRevision)
            && crossTabBridgeState.snapshotRevision > 0
            && crossTabBridgeState.throughRequestId === 0
            && !crossTabBridgeState.metadataInSettings,
        'Firefox leaked or omitted settings transport ordering metadata', crossTabBridgeState);
        await driver.switchTo().window(settingsProbeHandle);
        await driver.executeAsyncScript((original: unknown, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.sync.get('bpbSettings').then(({ bpbSettings = {} }: { bpbSettings?: Record<string, string> }) =>
                api.storage.sync.set({
                    bpbSettings: { ...bpbSettings, mapRouteColor: original },
                })).then(() => done(true), error => done(String(error)));
        }, crossTabSettings.original);
        await driver.close();
        await driver.switchTo().window(analyzerHandle);
        await waitForScript(driver, `
      return document.getElementById('bpb-map-route-color')?.value
        === ${JSON.stringify(crossTabSettings.original)};
    `, 'the restored Firefox analyzer route color');
        await driver.executeScript(webdriverScript(installAnalyzerBfcacheProbe));
        await driver.get(`https://${fixtureHost}:${fixture.port}/climber/climber.aspx?cid=900002`);
        const awayHandle = await driver.getWindowHandle();
        await driver.switchTo().newWindow('tab');
        await driver.get(optionsUrl);
        await driver.executeAsyncScript((changed: unknown, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.sync.get('bpbSettings').then(({ bpbSettings = {} }: { bpbSettings?: Record<string, string> }) =>
                api.storage.sync.set({
                    bpbSettings: { ...bpbSettings, mapRouteColor: changed },
                })).then(() => done(true), error => done(String(error)));
        }, crossTabSettings.changed);
        await driver.close();
        await driver.switchTo().window(awayHandle);
        await driver.navigate().back();
        const firefoxBfcacheState = await waitForScript<{
            token: string | null;
            hidePersisted: boolean | null;
            showPersisted: boolean | null;
            settingsGets: number | null;
            panels: number;
            calculators: number;
            viewports: number;
            toggles: number;
        }>(
            driver,
            webdriverScript(readAnalyzerBfcacheState, crossTabSettings.changed),
            'the exact Firefox BFCache analyzer restoration',
            15_000,
        );
        const restoredFromBfcache = firefoxBfcacheState.token === 'preserve-this-document'
            && firefoxBfcacheState.hidePersisted === true
            && firefoxBfcacheState.showPersisted === true
            && firefoxBfcacheState.settingsGets === 1
            && firefoxBfcacheState.panels === 1
            && firefoxBfcacheState.calculators === 1
            && firefoxBfcacheState.viewports === 1
            && firefoxBfcacheState.toggles === 1;
        const cleanRemount = firefoxBfcacheState.token === null
            && firefoxBfcacheState.hidePersisted === null
            && firefoxBfcacheState.showPersisted === null
            && firefoxBfcacheState.settingsGets === null
            && firefoxBfcacheState.panels === 1
            && firefoxBfcacheState.calculators === 1
            && firefoxBfcacheState.viewports === 1
            && firefoxBfcacheState.toggles === 1;
        firefoxBfcacheResult = { restored: restoredFromBfcache, state: firefoxBfcacheState };
        assertState(restoredFromBfcache || cleanRemount,
            'Firefox neither restored nor cleanly remounted the analyzer after history traversal',
            firefoxBfcacheResult);
        await driver.switchTo().newWindow('tab');
        await driver.get(optionsUrl);
        await driver.executeAsyncScript((original: unknown, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.sync.get('bpbSettings').then(({ bpbSettings = {} }: { bpbSettings?: Record<string, string> }) =>
                api.storage.sync.set({
                    bpbSettings: { ...bpbSettings, mapRouteColor: original },
                })).then(() => done(true), error => done(String(error)));
        }, crossTabSettings.original);
        await driver.close();
        await driver.switchTo().window(awayHandle);
        await waitForScript(driver, `
      return document.getElementById('bpb-map-route-color')?.value
        === ${JSON.stringify(crossTabSettings.original)};
    `, 'the post-BFCache Firefox route color restoration');
        const analyzerCanvas = await driver.findElement(By.css('#bpb-gpx-analysis canvas'));
        // The closed card previews a hovered chart point on its header row, in place.
        await driver.executeScript('arguments[0].scrollIntoView({ block: "center" });', analyzerCanvas);
        const closedSun = `
      const calculator = document.querySelector('.bpb-sun-calculator');
      const shown = name => {
        const node = calculator.querySelector('.bpb-sun-calculator__' + name);
        return node.getClientRects().length > 0 ? node.innerText.trim() : '';
      };
      const state = {
        expanded: calculator.querySelector('.bpb-sun-calculator__toggle').getAttribute('aria-expanded'),
        reading: shown('summary'), events: shown('header-events'),
        point: calculator.querySelector('.bpb-sun-calculator__summary').textContent,
        height: calculator.getBoundingClientRect().height,
        canvasTop: document.querySelector('#bpb-gpx-analysis canvas').getBoundingClientRect().top,
      };`;
        interface ClosedSun { expanded: string; reading: string; events: string; point: string; height: number; canvasTop: number }
        const sunClock = await driver.executeScript('return document.querySelector(".bpb-sun-calculator__limitation").textContent;') as string;
        assertState(/^Times in \S/.test(sunClock) && !sunClock.includes('estimated'),
            'Firefox did not load the time zone borders ahead of the GPX Sun', { sunClock });
        const closedSunAtRest = await driver.executeScript(`${closedSun} return state;`) as ClosedSun;
        await driver.actions().move({ origin: analyzerCanvas, x: 20, y: 0 }).perform();
        const closedSunHovered = await waitForScript<ClosedSun>(driver,
            `${closedSun} return state.reading ? state : false;`, 'the Firefox closed Sun hover preview');
        await driver.actions().move({ origin: Origin.VIEWPORT, x: 1, y: 1 }).perform();
        const closedSunRestored = await waitForScript<ClosedSun>(driver,
            `${closedSun} return state.reading ? false : state;`, 'the Firefox closed Sun card after hover');
        assertState(closedSunAtRest.expanded === 'false' && closedSunAtRest.reading === ''
            && /Sun \d+° [NSEW]{1,3} · \d+° (?:above|below)/.test(closedSunHovered.reading) && closedSunHovered.events === ''
            && /Hovered point/.test(closedSunHovered.point)
            && closedSunHovered.height === closedSunAtRest.height && closedSunHovered.canvasTop === closedSunAtRest.canvasTop
            && JSON.stringify(closedSunRestored) === JSON.stringify(closedSunAtRest),
        'Firefox chart hover did not preview and restore the closed Sun & Moon card in place',
        { closedSunAtRest, closedSunHovered, closedSunRestored });
        await analyzerCanvas.sendKeys(Key.ARROW_RIGHT);
        const selectedSunState = await waitForScript<{ summary: string }>(driver, `
      const calculator = document.querySelector(".bpb-sun-calculator");
      const summary = calculator?.querySelector(".bpb-sun-calculator__summary")?.textContent || "";
      const direction = calculator?.querySelector(".bpb-sun-calculator__direction")?.textContent || "";
      const moon = calculator?.querySelector(".bpb-sun-calculator__moon")?.textContent || "";
      const moonMarker = calculator?.querySelector(".bpb-sun-calculator__moon-marker");
      const moonRange = calculator?.querySelector(".bpb-sun-calculator__moon-visibility-range");
      const moonPath = moonRange?.querySelector(".bpb-sun-calculator__moon-visibility-path");
      const compass = calculator?.querySelector(".bpb-sun-calculator__compass-ring");
      const moonDisc = moonMarker?.querySelector(".bpb-sun-calculator__moon-marker-disc");
      const daylightRange = calculator?.querySelector(".bpb-sun-calculator__daylight-range");
      const daylightPath = daylightRange?.querySelector(".bpb-sun-calculator__daylight-path");
      const compassRect = compass?.getBoundingClientRect();
      const moonRect = moonDisc?.getBoundingClientRect();
      const moonRadius = compassRect && moonRect ? Math.hypot(
        moonRect.left + moonRect.width / 2 - (compassRect.left + compassRect.width / 2),
        moonRect.top + moonRect.height / 2 - (compassRect.top + compassRect.height / 2)
      ) : null;
      const moonPathStyle = moonPath ? getComputedStyle(moonPath) : null;
      const separateMoonBand = Number.isFinite(moonRadius)
        && Math.abs(compassRect.width * 0.19 - moonRadius) <= 1.5
        && / A 19 19 /.test(moonPath?.getAttribute("d") || "")
        && parseFloat(moonPathStyle?.strokeWidth || "0") >= 1.5
        && moonPathStyle?.stroke !== "none"
        && compassRect.width <= 104.5;
      return calculator?.querySelector(".bpb-sun-calculator__toggle")?.disabled === false
        && /°/.test(summary) && /^Sun \\d+° [NSEW]{1,3}$/.test(direction)
        && daylightRange?.hasAttribute('hidden') === false && /^M /.test(daylightPath?.getAttribute("d") || "")
        && /Moon \\d+° [NSEW]{1,3}/.test(moon)
        && /(?:above|below) horizon/.test(moon)
        && /(?:New Moon|Waxing|First Quarter|Full Moon|Waning|Last Quarter)/.test(moon)
        && /\\d+% lit/.test(moon)
        && /^[0-7]$/.test(calculator?.dataset.moonPhase || "")
        && moonMarker?.hidden === false && /^rotate\\(/.test(moonMarker.style.transform)
        && moonRange?.hasAttribute('hidden') === false && separateMoonBand
        && calculator?.querySelector(".bpb-sun-calculator__moon-icon path")?.getAttribute("d")
        ? { summary, direction, moon, moonBandGeometry: {
          compass: compassRect.width, moonRadius, path: moonPath.getAttribute("d")
        } } : false;
    `, 'the Firefox GPX Sun selection');
        assertState(/°/.test(selectedSunState.summary),
            'Firefox GPX Sun did not follow keyboard route selection', selectedSunState);
        const analyzerSunToggle = await driver.findElement(By.css('.bpb-sun-calculator__toggle'));
        if ((await analyzerSunToggle.getAttribute('aria-expanded')) !== 'true') await analyzerSunToggle.click();
        const analyzerSunSlider = await driver.findElement(By.css('.bpb-sun-calculator__time'));
        const readFirefoxSunGeometry = () => driver.executeScript(
            webdriverScript(readSunCalculatorGeometry),
        );
        const originalSunMinute = await driver.executeScript(
            'return { minute: Number(arguments[0].value), clock: document.querySelector(".bpb-sun-calculator__clock")?.textContent || "" };',
            analyzerSunSlider,
        ) as { minute: unknown; clock: unknown };
        const readFirefoxGeometryAtMinute = async (minute: number, expectedClock: string) => {
            await driver.executeScript(`
        const slider = arguments[0];
        slider.value = String(arguments[1]);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      `, analyzerSunSlider, minute);
            await waitForScript(driver, `
        const calculator = document.querySelector('.bpb-sun-calculator');
        return Number(calculator?.querySelector('.bpb-sun-calculator__time')?.value) === ${minute}
          && calculator?.querySelector('.bpb-sun-calculator__clock')?.textContent === ${JSON.stringify(expectedClock)};
      `, `the Firefox Sun clock at ${expectedClock}`);
            await driver.executeAsyncScript(`
        const done = arguments[arguments.length - 1];
        requestAnimationFrame(() => requestAnimationFrame(done));
      `);
            return readFirefoxSunGeometry();
        };
        const morningSunGeometry = await readFirefoxGeometryAtMinute(634, '10:34 AM') as { overflowingText: { length: number }; overflowingContainers: { length: number } };
        const afternoonSunGeometry = await readFirefoxGeometryAtMinute(843, '02:03 PM') as { overflowingText: { length: number }; overflowingContainers: { length: number } };
        const restoredSunGeometry = await readFirefoxGeometryAtMinute(
            originalSunMinute.minute as number,
            originalSunMinute.clock as string,
        );
        const stableSunGeometryKeys = [
            'calculatorHeight', 'toggleHeight', 'panelHeight', 'layoutHeight', 'whenHeight',
            'readingHeight', 'compassHeight', 'moonHeight', 'dayHeight', 'limitationHeight',
        ];
        const firefoxSunGeometryMatches = (left: unknown, right: unknown) => stableSunGeometryKeys.every(key =>
            Math.abs((left as Record<string, number>)[key] - (right as Record<string, number>)[key]) <= 0.5);
        assertState(firefoxSunGeometryMatches(morningSunGeometry, afternoonSunGeometry)
            && firefoxSunGeometryMatches(morningSunGeometry, restoredSunGeometry)
            && morningSunGeometry.overflowingText.length === 0
            && afternoonSunGeometry.overflowingText.length === 0
            && morningSunGeometry.overflowingContainers.length === 0
            && afternoonSunGeometry.overflowingContainers.length === 0,
        'Firefox changed a Sun and Moon subview height or overflowed between 10:34 AM and 02:03 PM',
        { morningSunGeometry, afternoonSunGeometry, restoredSunGeometry });
        const effectiveHeightAnalyzerHandle = await driver.getWindowHandle();
        const effectiveHeightWindowRect = await driver.manage().window().getRect();
        await driver.switchTo().newWindow('tab');
        const effectiveHeightSettingsHandle = await driver.getWindowHandle();
        await driver.get(optionsUrl);
        const originalHeightSettings = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            (api.storage.local.get('bpbDeviceSettings') as Promise<Record<string, FixtureRecord>>).then(({ bpbDeviceSettings }) =>
                api.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: { mapViewportHeight: 720 } }).then(() => done(bpbDeviceSettings.settings))).catch(error => done({ error: String(error) }));
        }) as { error: unknown; mapViewportHeight: unknown };
        assertState(!originalHeightSettings?.error,
            'Firefox could not stage the maximum route-explorer height', originalHeightSettings);
        await driver.switchTo().window(effectiveHeightAnalyzerHandle);
        const mapResizeGeometry = await driver.executeScript(`
      const coarse = matchMedia('(pointer: coarse)').matches;
      return { coarse, railHeight: coarse ? 44 : 16, targetSize: coarse ? 44 : 24 };
    `) as { railHeight: number; targetSize: number };
        await driver.manage().window().setRect({ width: 1200, height: 600 });
        const shortPreferredHeight = await waitForScript<{ contentHeight: number; viewportHeight: number }>(driver, `
      const map = document.getElementById('bpb-map-viewport');
      const frame = map?.querySelector('iframe[src*="MasterMap.aspx"]');
      const handle = document.getElementById('bpb-map-resize-handle');
      const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
      const labelledHeight = Number(/by (\\d+) pixels high/.exec(
        handle?.getAttribute('aria-label') || '')?.[1]);
      return map?.style.height === '${720 + mapResizeGeometry.railHeight}px' && contentHeight > 0
        && labelledHeight === contentHeight ? {
          viewportHeight: document.documentElement.clientHeight,
          contentHeight,
          labelledHeight,
        } : false;
    `, 'the short-window Firefox effective map height');
        await driver.manage().window().setRect({ width: 1200, height: 1100 });
        const grownUntouchedHeight = await waitForScript<{ contentHeight: number }>(driver, `
      const frame = document.querySelector('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
      const handle = document.getElementById('bpb-map-resize-handle');
      const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
      const labelledHeight = Number(/by (\\d+) pixels high/.exec(
        handle?.getAttribute('aria-label') || '')?.[1]);
      return contentHeight === 720 && labelledHeight === contentHeight
        ? { contentHeight, labelledHeight } : false;
    `, 'the grown untouched Firefox map preference');
        await driver.manage().window().setRect({ width: 1200, height: 600 });
        await waitForScript(driver, `
      const frame = document.querySelector('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
      return Math.round(frame?.getBoundingClientRect().height || 0)
        === ${shortPreferredHeight.contentHeight};
    `, 'the restored short Firefox map constraint');
        const effectiveMapHandle = await driver.findElement(By.id('bpb-map-resize-handle'));
        await driver.executeScript('arguments[0].focus();', effectiveMapHandle);
        await effectiveMapHandle.sendKeys(Key.ARROW_UP);
        const firstUpHeight = await waitForScript<{ contentHeight: number }>(driver, `
      const frame = document.querySelector('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
      const handle = document.getElementById('bpb-map-resize-handle');
      const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
      const labelledHeight = Number(/by (\\d+) pixels high/.exec(
        handle?.getAttribute('aria-label') || '')?.[1]);
      return contentHeight === ${shortPreferredHeight.contentHeight - 10}
        && labelledHeight === contentHeight ? { contentHeight, labelledHeight } : false;
    `, 'the first Firefox short-window ArrowUp');
        await effectiveMapHandle.sendKeys(Key.ARROW_DOWN);
        const firstDownHeight = await waitForScript<{ contentHeight: number }>(driver, `
      const frame = document.querySelector('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
      const handle = document.getElementById('bpb-map-resize-handle');
      const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
      const labelledHeight = Number(/by (\\d+) pixels high/.exec(
        handle?.getAttribute('aria-label') || '')?.[1]);
      return contentHeight === ${shortPreferredHeight.contentHeight}
        && labelledHeight === contentHeight ? { contentHeight, labelledHeight } : false;
    `, 'the first Firefox short-window ArrowDown');
        const pointerMovePrevented = await driver.executeScript(`
      const handle = document.getElementById('bpb-map-resize-handle');
      const rect = handle.getBoundingClientRect();
      const pointer = (type, y) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 23, pointerType: 'mouse',
        button: type === 'pointerdown' ? 0 : -1,
        buttons: type === 'pointermove' ? 1 : 0,
        clientX: rect.left + rect.width / 2,
        clientY: y,
      });
      handle.dispatchEvent(pointer('pointerdown', rect.top + rect.height / 2));
      const move = pointer('pointermove', rect.top + rect.height / 2 - 1);
      handle.dispatchEvent(move);
      handle.dispatchEvent(pointer('pointerup', rect.top + rect.height / 2 - 1));
      return move.defaultPrevented;
    `);
        const firstPointerHeight = await waitForScript<{ contentHeight: number }>(driver, `
      const frame = document.querySelector('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
      const handle = document.getElementById('bpb-map-resize-handle');
      const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
      const labelledHeight = Number(/by (\\d+) pixels high/.exec(
        handle?.getAttribute('aria-label') || '')?.[1]);
      return contentHeight === ${firstDownHeight.contentHeight - 1}
        && labelledHeight === contentHeight ? { contentHeight, labelledHeight } : false;
    `, 'the first Firefox short-window pointer pixel');
        await driver.manage().window().setRect({ width: 1200, height: 1100 });
        const grownInteractedHeight = await waitForScript<number>(driver, `
      const frame = document.querySelector('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
      const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
      return contentHeight === ${firstPointerHeight.contentHeight} ? contentHeight : false;
    `, 'the grown interacted Firefox map preference');
        await driver.switchTo().window(effectiveHeightSettingsHandle);
        const persistedEffectiveHeight = await driver.executeAsyncScript((expected: unknown, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            const deadline = Date.now() + 5000;
            const read = () => (api.storage.local.get('bpbDeviceSettings') as Promise<Record<string, { settings: FixtureRecord }>>).then(({ bpbDeviceSettings: { settings: bpbSettings } }) => {
                if (bpbSettings.mapViewportHeight === expected) done(bpbSettings.mapViewportHeight);
                else if (Date.now() >= deadline) done({ value: bpbSettings.mapViewportHeight });
                else setTimeout(read, 25);
            }).catch(error => done({ error: String(error) }));
            read();
        }, firstPointerHeight.contentHeight);
        assertState(shortPreferredHeight.contentHeight
            === shortPreferredHeight.viewportHeight - 16 - mapResizeGeometry.railHeight
            && grownUntouchedHeight.contentHeight === 720
            && firstUpHeight.contentHeight === shortPreferredHeight.contentHeight - 10
            && firstDownHeight.contentHeight === shortPreferredHeight.contentHeight
            && firstPointerHeight.contentHeight === firstDownHeight.contentHeight - 1
            && pointerMovePrevented
            && persistedEffectiveHeight === firstPointerHeight.contentHeight
            && grownInteractedHeight === firstPointerHeight.contentHeight,
        'Firefox short-window map height diverged from visible geometry or preference semantics', {
            shortPreferredHeight, grownUntouchedHeight, firstUpHeight, firstDownHeight,
            firstPointerHeight, pointerMovePrevented, persistedEffectiveHeight,
            grownInteractedHeight,
        });
        await driver.executeAsyncScript((original: FixtureRecord, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: { mapViewportHeight: original.mapViewportHeight } })
                .then(() => done(true), error => done({ error: String(error) }));
        }, originalHeightSettings);
        await driver.close();
        await driver.switchTo().window(effectiveHeightAnalyzerHandle);
        await driver.manage().window().setRect(effectiveHeightWindowRect);
        await waitForScript(driver, `
      return document.getElementById('bpb-map-viewport')?.style.height
        === '${((originalHeightSettings.mapViewportHeight as number) || 450) + (mapResizeGeometry.railHeight as number)}px';
    `, 'the restored Firefox preferred map height');
        await driver.executeScript(
            'arguments[0].scrollIntoView({ block: "center", inline: "nearest" });',
            analyzerCanvas,
        );
        const routeExplorerLayout = await waitForScript<{
            ready: boolean;
            display: string;
            layoutState: string;
            mapPosition: string;
            sideBySide: boolean;
            mapVisible: boolean;
            chartVisible: boolean;
            fullScreenWithMap: boolean;
            documentOverflow: boolean;
        }>(driver, `
      const explorer = document.getElementById('bpb-route-explorer');
      const map = document.getElementById('bpb-map-viewport');
      const mapColumn = explorer?.querySelector('.bpb-route-explorer__map-column');
      const analysis = document.getElementById('bpb-gpx-analysis');
      const canvas = analysis?.querySelector('canvas');
      const mapRect = map?.getBoundingClientRect();
      const analysisRect = analysis?.getBoundingClientRect();
      const canvasRect = canvas?.getBoundingClientRect();
      const viewportHeight = document.documentElement.clientHeight;
      const state = {
        viewportWidth: document.documentElement.clientWidth,
        display: explorer ? getComputedStyle(explorer).display : null,
        layoutState: explorer?.dataset.layout || '',
        mapPosition: mapColumn ? getComputedStyle(mapColumn).position : null,
        sideBySide: Boolean(mapRect && analysisRect) && mapRect.right <= analysisRect.left + 1,
        mapVisible: Boolean(mapRect) && mapRect.top >= -1 && mapRect.bottom <= viewportHeight + 1,
        chartVisible: Boolean(canvasRect) && canvasRect.top >= -1 && canvasRect.bottom <= viewportHeight + 1,
        fullScreenWithMap: Boolean(document.querySelector(
          '.bpb-route-explorer__map-details a[href*="BigMap.aspx"]'
        )),
        documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
      return {
        ...state,
        ready: state.display === 'flex'
          && state.layoutState === 'side'
          && state.mapPosition === 'sticky'
          && state.sideBySide
          && state.mapVisible
          && state.chartVisible
          && state.fullScreenWithMap
          && !state.documentOverflow,
      };
    `, 'the Firefox route explorer layout', 5_000, state => state?.ready);
        assertState(
            routeExplorerLayout.display === 'flex'
            && routeExplorerLayout.layoutState === 'side'
            && routeExplorerLayout.mapPosition === 'sticky'
            && routeExplorerLayout.sideBySide
            && routeExplorerLayout.mapVisible
            && routeExplorerLayout.chartVisible
            && routeExplorerLayout.fullScreenWithMap
            && !routeExplorerLayout.documentOverflow,
            'Firefox route explorer did not keep the map and active chart together',
            routeExplorerLayout,
        );
        const firefoxResizeTargets = await driver.executeScript(`
      const rect = element => {
        if (!element) return null;
        const value = element.getBoundingClientRect();
        return { left: value.left, right: value.right, top: value.top, bottom: value.bottom,
          width: value.width, height: value.height };
      };
      const map = document.getElementById('bpb-map-viewport');
      const mapFrame = map?.querySelector('iframe[src*="MasterMap.aspx"]');
      const mapHandle = document.getElementById('bpb-map-resize-handle');
      const mapGrip = mapHandle?.querySelector('.bpb-map-resize-grip');
      const mapDetails = map?.parentElement
        ?.querySelector('.bpb-route-explorer__map-details');
      const mapRect = rect(map);
      const mapFrameRect = rect(mapFrame);
      const mapHandleRect = rect(mapHandle);
      const nativeZoomLocalRect = mapFrame?.contentDocument
        ?.querySelector('.leaflet-control-zoom')?.getBoundingClientRect();
      const nativeZoomRect = mapFrameRect && nativeZoomLocalRect ? {
        left: mapFrameRect.left + nativeZoomLocalRect.left,
        right: mapFrameRect.left + nativeZoomLocalRect.right,
        top: mapFrameRect.top + nativeZoomLocalRect.top,
        bottom: mapFrameRect.top + nativeZoomLocalRect.bottom,
      } : null;
      const textWalker = mapDetails
        ? document.createTreeWalker(mapDetails, NodeFilter.SHOW_TEXT) : null;
      let firstDetailsText = null;
      while (textWalker && (firstDetailsText = textWalker.nextNode())) {
        if (firstDetailsText.textContent.trim()) break;
      }
      const detailsTextRange = firstDetailsText ? document.createRange() : null;
      detailsTextRange?.selectNodeContents(firstDetailsText);
      const detailsTextRect = detailsTextRange?.getBoundingClientRect();
      const report = document.getElementById('ascent-report');
      const splitHandle = document.getElementById('bpb-ascent-table-resize-handle');
      const summary = document.getElementById('ascent-summary');
      return {
        mapFrame: mapFrameRect,
        mapHandle: mapHandleRect,
        mapRailHeight: mapRect && mapFrameRect ? mapRect.bottom - mapFrameRect.bottom : null,
        mapOverlap: mapFrameRect && mapHandleRect ? mapFrameRect.bottom - mapHandleRect.top : null,
        mapRightAligned: mapRect && mapHandleRect
          ? Math.abs(mapRect.right - mapHandleRect.right) <= 1 : false,
        mapBottomAligned: mapRect && mapHandleRect
          ? Math.abs(mapRect.bottom - mapHandleRect.bottom) <= 1 : false,
        mapGrip: rect(mapGrip),
        mapOverlapsNativeZoom: nativeZoomRect && mapHandleRect ? !(
          mapHandleRect.right <= nativeZoomRect.left
          || mapHandleRect.left >= nativeZoomRect.right
          || mapHandleRect.bottom <= nativeZoomRect.top
          || mapHandleRect.top >= nativeZoomRect.bottom
        ) : null,
        mapBackground: mapHandle ? getComputedStyle(mapHandle).backgroundColor : null,
        mapBorder: mapHandle ? getComputedStyle(mapHandle).borderWidth : null,
        mapTouchAction: mapHandle ? getComputedStyle(mapHandle).touchAction : null,
        mapDetailsLeadingBreak: mapDetails?.firstChild?.nodeName === 'BR',
        mapDetailsText: firstDetailsText?.textContent.trim() || '',
        mapDetailsTextGap: mapFrameRect && detailsTextRect
          ? detailsTextRect.top - mapFrameRect.bottom : null,
        report: rect(report),
        splitHandle: rect(splitHandle),
        splitTouchAction: splitHandle ? getComputedStyle(splitHandle).touchAction : null,
        summary: rect(summary),
      };
    `) as { mapHandle: { width: number; height: number }; mapRailHeight: number; mapOverlap: number; mapRightAligned: unknown; mapBottomAligned: unknown; mapGrip: { width: number; height: number }; mapOverlapsNativeZoom: boolean; mapBackground: string; mapBorder: string; mapTouchAction: string; mapDetailsLeadingBreak: boolean; mapDetailsText: string; mapDetailsTextGap: number; splitHandle: { width: number; height: number; left: number; right: number }; report: { right: number }; summary: { left: number }; splitTouchAction: string };
        assertState(
            Math.abs(firefoxResizeTargets.mapHandle?.width - mapResizeGeometry.targetSize) <= 0.5
        && Math.abs(firefoxResizeTargets.mapHandle?.height - mapResizeGeometry.targetSize) <= 0.5
        && Math.abs(firefoxResizeTargets.mapRailHeight - mapResizeGeometry.railHeight) <= 0.5
        && Math.abs(firefoxResizeTargets.mapOverlap
            - (mapResizeGeometry.targetSize - mapResizeGeometry.railHeight)) <= 0.5
        && firefoxResizeTargets.mapRightAligned
        && firefoxResizeTargets.mapBottomAligned
        && Math.abs(firefoxResizeTargets.mapGrip?.width - 16) <= 0.5
        && Math.abs(firefoxResizeTargets.mapGrip?.height - 16) <= 0.5
        && firefoxResizeTargets.mapOverlapsNativeZoom === false
        && firefoxResizeTargets.mapBackground === 'rgba(0, 0, 0, 0)'
        && firefoxResizeTargets.mapBorder === '0px'
        && firefoxResizeTargets.mapTouchAction === 'none'
        && firefoxResizeTargets.mapDetailsLeadingBreak === false
        && firefoxResizeTargets.mapDetailsText.startsWith('GPS Waypoints')
        && firefoxResizeTargets.mapDetailsTextGap >= mapResizeGeometry.railHeight - 1
        && firefoxResizeTargets.mapDetailsTextGap <= mapResizeGeometry.railHeight + 8
        && Math.abs(firefoxResizeTargets.splitHandle?.width - 13) <= 0.5
        && firefoxResizeTargets.splitHandle?.height >= 43.5
        && firefoxResizeTargets.report?.right <= firefoxResizeTargets.splitHandle.left + 1
        && firefoxResizeTargets.splitHandle.right <= firefoxResizeTargets.summary?.left + 1
        && firefoxResizeTargets.splitTouchAction === 'none',
            'Firefox resize targets were undersized or overlapped native controls',
            firefoxResizeTargets,
        );
        const analyzerSunBefore = await driver.executeScript(
            'const slider = arguments[0]; return { value: Number(slider.value), valueText: slider.getAttribute("aria-valuetext") || "" };',
            analyzerSunSlider,
        ) as { value: number; valueText: unknown };
        await driver.executeScript('arguments[0].focus();', analyzerSunToggle);
        // The ring is drawn on the native thumb, whose style a page cannot read.
        const sunDayLine = await driver.findElement(By.css('.bpb-sun-calculator__day'));
        const unfocusedSunSlider = await sunDayLine.takeScreenshot();
        await driver.actions().sendKeys(Key.TAB).perform();
        const sunFocusRingPainted = await sunDayLine.takeScreenshot() !== unfocusedSunSlider;
        await driver.actions().sendKeys(Key.ARROW_RIGHT).perform();
        const analyzerSunAccessibility = await waitForScript<{
            height: number;
            focusVisible: boolean;
            horizon: string;
            elevation: string;
            chevronTransform: string;
        }>(driver, `
      const slider = document.querySelector('.bpb-sun-calculator__time');
      const valueText = slider?.getAttribute('aria-valuetext') || '';
      return slider && Number(slider.value) === ${JSON.stringify(analyzerSunBefore.value + 1)}
        && valueText !== ${JSON.stringify(analyzerSunBefore.valueText)}
        && /\\d.*:\\d.*(?:[A-Z]{2,5}|UTC)/.test(valueText) ? {
        height: slider.getBoundingClientRect().height,
        valueText,
        focusVisible: slider.matches(':focus-visible'),
        horizon: slider.closest('.bpb-sun-calculator')?.dataset.horizon || '',
        elevation: slider.closest('.bpb-sun-calculator')
          ?.querySelector('.bpb-sun-calculator__elevation')?.textContent || '',
        chevronTransform: getComputedStyle(slider.closest('.bpb-sun-calculator')
          ?.querySelector('.bpb-sun-calculator__chevron')).transform,
      } : false;
    `, 'the Firefox GPX Sun slider semantics');
        const analyzerSunLayout = await driver.executeScript(`
      const panel = document.getElementById('bpb-gpx-analysis');
      const calculator = panel?.querySelector('.bpb-sun-calculator');
      return {
        panelOverflow: Boolean(panel) && panel.scrollWidth > panel.clientWidth,
        calculatorOverflow: Boolean(calculator) && calculator.scrollWidth > calculator.clientWidth,
        documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        calculatorColumns: calculator
          ? getComputedStyle(calculator.querySelector('.bpb-sun-calculator__layout')).gridTemplateColumns
          : '',
      };
    `) as { panelOverflow: unknown; calculatorOverflow: unknown; documentOverflow: unknown; calculatorColumns: string };
        assertState(
            analyzerSunAccessibility.height >= 44 && analyzerSunAccessibility.focusVisible
            && sunFocusRingPainted
            && /^(above|below)$/.test(analyzerSunAccessibility.horizon)
            && analyzerSunAccessibility.elevation.includes(analyzerSunAccessibility.horizon)
            && analyzerSunAccessibility.chevronTransform !== 'none'
            && !analyzerSunLayout.panelOverflow
            && !analyzerSunLayout.calculatorOverflow
            && !analyzerSunLayout.documentOverflow
            && analyzerSunLayout.calculatorColumns.split(' ').length === 2,
            'Firefox GPX Sun slider lacks clock semantics, keyboard focus, or target geometry',
            { accessibility: analyzerSunAccessibility, sunFocusRingPainted, layout: analyzerSunLayout },
        );
        await writeElementScreenshot(
            driver,
            '#bpb-gpx-analysis',
            process.env.BPB_VERIFY_FIREFOX_ANALYZER_SCREENSHOT as string,
        );
        if (process.env.BPB_VERIFY_FIREFOX_ANALYZER_NARROW_SCREENSHOT) {
            const previousRect = await driver.manage().window().getRect();
            await driver.manage().window().setRect({ width: 480, height: 900 });
            await driver.wait(() => driver.executeScript('return innerWidth < 680;'), 5_000,
                'Firefox ascent viewport to become narrow');
            await writeElementScreenshot(
                driver,
                '#bpb-gpx-analysis',
                process.env.BPB_VERIFY_FIREFOX_ANALYZER_NARROW_SCREENSHOT,
            );
            await driver.manage().window().setRect(previousRect);
        }

        const terrainToggle = await driver.findElement(By.css(surfaceSelectors.terrainToggle));
        await driver.executeScript((extensionRoot: string, selector: string) => {
            window.__bpbTerrainForgeryDrained = false;
            const receiveDrain = (event: MessageEvent) => {
                if (event.source !== window || event.data?.__bpbTerrainProbe !== 'drained') return;
                window.removeEventListener('message', receiveDrain as unknown as EventListener);
                window.__bpbTerrainForgeryDrained = true;
            };
            window.addEventListener('message', receiveDrain as unknown as EventListener);
            document.querySelector<FixtureElement>(selector)?.click();
            for (const type of ['requestConsent', 'init', 'prefetch']) {
                window.postMessage({
                    __bpbTerrain: true,
                    dir: 'toCS',
                    type,
                    routeSegments: [[[48.7, -121.8], [48.71, -121.81]]],
                    center: [48.7, -121.8],
                    zoom: 13,
                    viewport: { width: 1000, height: 760 },
                }, location.origin);
            }
            window.postMessage({ __bpbTerrainProbe: 'drained' }, location.origin);
            const direct = document.createElement('iframe');
            direct.id = 'bpb-forged-terrain-frame';
            direct.src = new URL('terrain/terrain.html', extensionRoot).href;
            window.__bpbForgedTerrainReady = false;
            window.addEventListener('message', event => {
                if (event.source === direct.contentWindow && event.data?.__bpbTerrainFrame === true
                    && event.data?.type === 'ready') window.__bpbForgedTerrainReady = true;
            });
            direct.addEventListener('load', () => {
                direct.contentWindow!.postMessage({
                    __bpbTerrainFrame: true,
                    dir: 'toFrame',
                    type: 'init',
                    activation: 'guessed',
                    routeSegments: [[[48.7, -121.8], [48.71, -121.81]]],
                    basemaps: [{ name: 'Forged', tiles: ['https://tiles.maptoolkit.org/{z}/{x}/{y}.png'] }],
                }, new URL(extensionRoot).origin);
            }, { once: true });
            document.body.append(direct);
        }, baseUrl, surfaceSelectors.terrainToggle);
        const forgedFrame = await driver.findElement(By.id('bpb-forged-terrain-frame'));
        await driver.wait(async () => driver.executeScript(
            'return window.__bpbTerrainForgeryDrained === true && window.__bpbForgedTerrainReady === true;'), 5_000,
        'Firefox forged terrain fixture to finish delivery');
        await driver.executeScript(`
          const direct = document.getElementById('bpb-forged-terrain-frame');
          direct.contentWindow.postMessage({
            __bpbTerrainFrame: true,
            dir: 'toFrame',
            type: 'init',
            activation: 'guessed-after-ready',
            routeSegments: [[[48.7, -121.8], [48.71, -121.81]]]
          }, new URL(arguments[0]).origin);
        `, baseUrl);

        // Normalize the page coordinator after the scripted click. Depending
        // on when the rejected bridge reply arrives, it may already be idle or
        // still be in its cancelable loading state. Escape is inert when idle,
        // so one real keypress plus the visible idle postcondition avoids
        // turning an unconditional second click into an accidental close.
        await terrainToggle.sendKeys(Key.ESCAPE);
        await driver.wait(async () => driver.executeScript((selector: string) => {
            const toggle = document.querySelector<FixtureElement>(selector);
            return toggle?.getAttribute('aria-busy') !== 'true'
                && toggle?.getAttribute('aria-pressed') === 'false'
                && document.querySelectorAll<FixtureElement>('#bpb-terrain-frame').length === 0;
        }, surfaceSelectors.terrainToggle), 5_000, 'Firefox terrain toggle to finish stopping');
        await terrainToggle.click();
        const activeTerrainState = await waitForScript<{ ready: boolean; origin: string }>(driver, `
          const frames = document.querySelectorAll('#bpb-terrain-frame');
          const origin = frames[0]?.src || '';
          const toggle = document.querySelector(${JSON.stringify(surfaceSelectors.terrainToggle)});
          return {
            ready: frames.length === 1 && origin.startsWith('moz-extension://'),
            frames: frames.length,
            origin,
            busy: toggle?.getAttribute('aria-busy') || '',
            pressed: toggle?.getAttribute('aria-pressed') || '',
            failure: document.getElementById('bpb-terrain-failure')?.textContent || ''
          };`, 'Firefox ascent 3D extension frame',
        TERRAIN_COORDINATOR_LOAD_TIMEOUT_MS + 5_000, state => state?.ready);
        const ascentFrameOrigin = activeTerrainState.origin;

        await driver.switchTo().frame(forgedFrame);
        const forgedFrameState = await driver.executeScript(`return {
          map: Boolean(document.getElementById("bpb-terrain-map")),
          providerRequests: performance.getEntriesByType("resource")
            .map(entry => entry.name)
            .filter(name => /mapterhorn|maptoolkit|opentopomap|arcgisonline|trimbleoutdoors|caltopo/i.test(name))
        };`) as { providerRequests: { length: number } };
        await driver.switchTo().defaultContent();
        const forgedHostState = await driver.executeScript(`return {
          consent: Boolean(document.getElementById("bpb-terrain-consent")),
          bridgeFrames: document.querySelectorAll("#bpb-terrain-frame").length
        };`) as { consent: unknown };
        assertState(
            !(forgedFrameState as { map?: unknown }).map
            && forgedFrameState.providerRequests.length === 0
            && !forgedHostState.consent,
            'Firefox host forgeries started terrain work',
            { forgedFrameState, forgedHostState },
        );
        await driver.executeScript("document.getElementById('bpb-forged-terrain-frame')?.remove();");
        assertState(
            ascentFrameOrigin.startsWith('moz-extension://'),
            'Firefox ascent 3D did not create an extension-owned frame',
            ascentFrameOrigin,
        );

        await driver.get(`https://${fixtureHost}:${fixture.port}/Peak.aspx?pid=2829`);
        await driver.wait(until.elementLocated(By.id('bpb-peak-links')), 10_000);
        await driver.wait(until.elementLocated(By.css(surfaceSelectors.terrainToggle)), 10_000);
        const peakSunPlacement = await waitForPageFunction(driver, readPeakSunPlacement,
            'the independent Peak Sun card row with its native map link', 10_000);
        assertPeakMapLinks(await driver.executeScript(webdriverScript(readPeakMapLinks)));
        const peakState = await waitForScript<{
            links: string[];
            theme: string | null;
            framePreserved: boolean;
            sunDateInput: boolean;
            sunExpanded: boolean;
            sunSummary: string;
            moon: string;
            moonPhase: string;
            moonIcon: string;
            moonMarker: string;
            moonBand: boolean;
            sunStyled: boolean;
        }>(driver, `
      const button = document.querySelector(${JSON.stringify(surfaceSelectors.terrainToggle)});
      const mount = document.getElementById("bpb-map-viewport");
      const sun = document.querySelector(".bpb-sun-calculator");
      return button && mount && sun && !button.disabled ? {
        links: Array.from(document.querySelectorAll("#bpb-peak-links a"),
          link => link.textContent.trim()),
        theme: document.documentElement.getAttribute("data-bpb-theme"),
        framePreserved: document.getElementById("Gmap")?.parentElement === mount,
        sunDateInput: Boolean(sun.querySelector('input[type="date"]')),
        sunExpanded: sun.querySelector(".bpb-sun-calculator__panel")?.hidden === false,
        sunSummary: sun.querySelector(".bpb-sun-calculator__direction")?.textContent || "",
        moon: sun.querySelector(".bpb-sun-calculator__moon")?.textContent || "",
        moonPhase: sun.dataset.moonPhase || "",
        moonIcon: sun.querySelector(".bpb-sun-calculator__moon-icon path")?.getAttribute("d") || "",
        moonMarker: sun.querySelector(".bpb-sun-calculator__moon-marker")?.style.transform || "",
        moonBand: sun.querySelector(".bpb-sun-calculator__moon-visibility-range")?.hasAttribute("hidden") === false
          && / A 19 19 /.test(sun.querySelector(".bpb-sun-calculator__moon-visibility-path")
            ?.getAttribute("d") || ""),
        sunStyled: getComputedStyle(sun).getPropertyValue("--bpb-sun-bg").trim() !== "",
      } : false;
    `, 'the Firefox Peak surface', 10_000, state =>
            /^rotate\(/.test(state?.moonMarker || '') && state?.moonBand === true);
        assertState(
            peakState.links?.length === 5
        && peakState.links[0] === 'Windy summit forecast'
        && peakState.links[1] === 'Copernicus satellite imagery'
        && peakState.links[2] === 'AirNow fire & smoke'
        && peakState.links[3] === 'CascadeClimbers search'
        && peakState.links[4] === 'Avalanche forecasts — Avalanche.org'
        && peakState.theme !== null && peakState.framePreserved
        && peakSunPlacement && peakState.sunDateInput && peakState.sunExpanded
        && /°/.test(peakState.sunSummary)
        && /Moon \d+° [NSEW]{1,3}/.test(peakState.moon)
        && /(?:above|below) horizon/.test(peakState.moon)
        && /(?:New Moon|Waxing|First Quarter|Full Moon|Waning|Last Quarter)/
            .test(peakState.moon)
        && /\d+% lit/.test(peakState.moon)
        && /^[0-7]$/.test(peakState.moonPhase) && peakState.moonIcon
        && /^rotate\(/.test(peakState.moonMarker) && peakState.moonBand
        && peakState.sunStyled,
            'Firefox Peak links, theme, 3D mount, or Sun calculator did not initialize',
            peakState,
        );
        const peakSunToggle = await driver.findElement(By.css('.bpb-sun-calculator__toggle'));
        if ((await peakSunToggle.getAttribute('aria-expanded')) !== 'true') await peakSunToggle.click();
        const peakSunTarget = await driver.executeScript(`
      const slider = document.querySelector('.bpb-sun-calculator__time');
      return slider ? {
        height: slider.getBoundingClientRect().height,
        valueText: slider.getAttribute('aria-valuetext') || '',
        horizon: slider.closest('.bpb-sun-calculator')?.dataset.horizon || '',
        elevation: slider.closest('.bpb-sun-calculator')
          ?.querySelector('.bpb-sun-calculator__elevation')?.textContent || '',
        chevronTransform: getComputedStyle(slider.closest('.bpb-sun-calculator')
          ?.querySelector('.bpb-sun-calculator__chevron')).transform,
      } : null;
    `) as { height: number; valueText: unknown; horizon: string; elevation: string; chevronTransform: string };
        assertState(
            peakSunTarget?.height >= 44 && /\d.*:\d/.test((peakSunTarget?.valueText as string) || '')
            && /^(above|below)$/.test(peakSunTarget?.horizon || '')
            && peakSunTarget.elevation.includes(peakSunTarget.horizon)
            && peakSunTarget?.chevronTransform !== 'none',
            'Firefox Peak Sun slider lacks clock semantics or target geometry',
            peakSunTarget,
        );
        await writeElementScreenshot(
            driver,
            '.bpb-sun-calculator',
            process.env.BPB_VERIFY_FIREFOX_PEAK_SCREENSHOT as string,
        );
        if (process.env.BPB_VERIFY_FIREFOX_PEAK_NARROW_SCREENSHOT) {
            const previousRect = await driver.manage().window().getRect();
            await driver.manage().window().setRect({ width: 480, height: 900 });
            await driver.wait(() => driver.executeScript('return innerWidth < 680;'), 5_000,
                'Firefox peak viewport to become narrow');
            const narrowPeakSun = await driver.executeScript(`
      const calculator = document.querySelector('.bpb-sun-calculator');
      const rect = calculator?.getBoundingClientRect();
      return {
        viewportWidth: document.documentElement.clientWidth,
        insideViewport: Boolean(rect) && rect.left >= -1
          && rect.right <= document.documentElement.clientWidth + 1,
        calculatorOverflow: calculator ? calculator.scrollWidth > calculator.clientWidth : true,
      };
    `) as { insideViewport: unknown; calculatorOverflow: unknown };
            assertState(
                narrowPeakSun?.insideViewport && !narrowPeakSun?.calculatorOverflow,
                'Firefox Peak Sun calculator overflowed its narrow viewport',
                narrowPeakSun,
            );
            await writeElementScreenshot(
                driver,
                '.bpb-sun-calculator',
                process.env.BPB_VERIFY_FIREFOX_PEAK_NARROW_SCREENSHOT,
            );
            await driver.manage().window().setRect(previousRect);
        }

        await driver.get(`https://${fixtureHost}:${fixture.port}/map/BigMap.aspx?t=A&d=2296`);
        const bigMapState = await waitForScript<{ theme: string | null; frameReady: boolean }>(driver, `
      const button = document.querySelector(${JSON.stringify(surfaceSelectors.terrainToggle)});
      return button && !button.disabled && document.getElementById("bpb-map-viewport") ? {
        theme: document.documentElement.getAttribute("data-bpb-theme"),
        frameReady: Boolean(document.getElementById("if")?.contentWindow?.mapsPlaceholder),
      } : false;
    `, 'the Firefox BigMap surface');
        assertState(
            bigMapState.theme !== null && bigMapState.frameReady,
            'Firefox BigMap bridge or native frame did not initialize',
            bigMapState,
        );

        await driver.get(
            `https://${fixtureHost}:${fixture.port}/map/BigMap.aspx?cy=48.83115&cx=-121.60214&z=14&t=P&d=2829&c=0&hj=300&cyn=0`,
        );
        const peakBigMapState = await waitForScript<{ title: string; markerReady: boolean }>(driver, `
      const button = document.querySelector(${JSON.stringify(surfaceSelectors.terrainToggle)});
      const iframe = document.getElementById("if");
      return button && !button.disabled && document.getElementById("bpb-map-viewport") ? {
        title: button.title,
        markerReady: Boolean(iframe?.contentWindow?.mapsPlaceholder),
      } : false;
    `, 'the Firefox Full Screen peak map surface');
        assertState(
            peakBigMapState.title === 'View this peak on 3D terrain' && peakBigMapState.markerReady,
            'Firefox Full Screen peak map did not expose the 3D toggle',
            peakBigMapState,
        );

        // All ignored-climber surfaces use the real isolated bundles and worker.
        await driver.get(optionsUrl);
        const ignoredSaved = await driver.executeAsyncScript(`
            const done = arguments[arguments.length - 1];
            (async () => {
                const keys = ['bpbIgnoredClimbers', 'bpbPeakReportFilter', 'bpbFavoriteClimbers'];
                const local = await browser.storage.local.get(keys), sync = await browser.storage.sync.get('bpbSettings');
                await browser.storage.sync.set({ bpbSettings: { ...sync.bpbSettings, favoritesSource: 'custom' } });
                await browser.storage.local.set({ bpbIgnoredClimbers: { schemaVersion: 1, revision: 501,
                    entries: [6723, 38769, 900002].map(cid => ({ cid, name: 'Example', addedAt: 1 })) },
                    bpbPeakReportFilter: { schemaVersion: 1, favoritesOnly: false },
                    bpbFavoriteClimbers: { schemaVersion: 1, entries: [{ cid: 38769, name: 'Example', addedAt: 1, source: 'manual' }] } });
                done({ keys, local, sync });
            })().catch(error => done({ error: error.message }));
        `) as { error: unknown };
        assertState(!ignoredSaved.error, 'Firefox ignored fixture seeding failed', ignoredSaved);
        const captureIgnored = async (surface: string, selector: string) => {
            if (!process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR) return;
            for (const theme of ['light', 'dark']) {
                await driver.executeScript('document.documentElement.dataset.bpbTheme = arguments[0];', theme);
                for (const [width, height] of [[surface === 'manager' ? 1024 : 1440, surface === 'manager' ? 900 : 1000], [390,844]]) {
                    await driver.manage().window().setRect({ width, height });
                    const actual = await driver.executeScript('return { width: window.innerWidth, height: window.innerHeight, outerHeight: window.outerHeight };') as { width: number; outerHeight: number; height: number };
                    const zoom = actual.width / width;
                    if (zoom !== 1) {
                        await driver.setContext(firefox.Context.CHROME);
                        try { await driver.executeScript('window.gBrowser.selectedBrowser.fullZoom = arguments[0];', zoom); }
                        finally { await driver.setContext(firefox.Context.CONTENT); }
                    }
                    await driver.manage().window().setRect({ width, height: Math.round(height * zoom + actual.outerHeight - actual.height) });
                    const viewport = await driver.executeScript('return { width: window.innerWidth, height: window.innerHeight };') as { width: unknown; height: unknown };
                    await driver.executeScript('document.querySelector(arguments[0]).scrollIntoView({block:"center"});', selector);
                    await writeFile(path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR,
                        `firefox-${surface}-${theme}-${width}.png`), await driver.takeScreenshot(), 'base64');
                    console.log(`  Firefox ignored ${surface} ${theme}: hidden CSS viewport ${viewport.width}x${viewport.height}`);
                    await driver.setContext(firefox.Context.CHROME);
                    try { await driver.executeScript('window.gBrowser.selectedBrowser.fullZoom = 1;'); }
                    finally { await driver.setContext(firefox.Context.CONTENT); }
                }
            }
        };
        try {
            await driver.get(`https://${fixtureHost}:${fixture.port}/climber/climber.aspx?cid=900002`);
            await waitForScript(driver, 'return document.getElementById("bpb-climber-ignore")?.textContent === "Unignore";', 'Firefox profile ignored state');
            await captureIgnored('profile', '#bpb-climber-ignore');
            await driver.get(`${favoritesUrl}#ignored`);
            await waitForScript(driver, 'return document.getElementById("ignored-tab")?.getAttribute("aria-selected") === "true" && document.querySelectorAll("#ignored-list .favorite-item").length === 3;', 'Firefox ignored manager');
            await captureIgnored('manager', '#ignored-list');
            await driver.get(`https://${fixtureHost}:${fixture.port}/peak.aspx?pid=2296&ignored=1`);
            await waitForScript(driver, 'return document.getElementById("bpb-peak-report-tools")?.textContent.includes("Show ignored · 1");', 'Firefox peak ignored reports');
            await driver.findElement(By.css('.bpb-report-favorites')).click();
            await waitForScript(driver, 'return document.querySelector(".bpb-report-empty")?.hidden === false;', 'Firefox favorite and ignore overlap');
            await captureIgnored('peak-empty', '#bpb-peak-report-tools');
            await driver.findElement(By.css('button[aria-label="Show 1 ignored reports"]')).click();
            await waitForScript(driver, 'return document.querySelector(".bpb-report-empty")?.hidden === true;', 'Firefox temporary peak reveal');
            for (const surface of ['list', 'compact', 'detail']) {
                await driver.get(`https://${fixtureHost}:${fixture.port}/climber/${surface === 'detail'
                    ? 'ascent.aspx?aid=ignored&ignored=1' : `PeakAscents.aspx?pid=1039${surface === 'compact' ? '&compact=1' : ''}`}`);
                const state = await waitForScript<{ label: string }>(driver, `
                    const button = document.querySelector('button[aria-label^="Show"][aria-label*="ignored"]');
                    return button && !button.hidden ? { label: button.getAttribute('aria-label') } : false;
                `, `Firefox ignored ${surface}`);
                assertState(/ignored/.test(state.label), 'Firefox ignored reveal missing', state);
                if (surface === 'detail') {
                    const boundary = await driver.executeScript(`return {
                        hidden: document.getElementById('bpb-ascent-report-content').parentElement.style.display === 'none',
                        map: Boolean(document.getElementById('Gmap')), srcdoc: document.querySelector('#bpb-ascent-report-content iframe')?.getAttribute('srcdoc') ?? null };`) as { hidden: unknown; srcdoc: unknown };
                    assertState(boundary.hidden && (boundary as { map?: unknown }).map && boundary.srcdoc === null, 'Firefox detail boundary failed', boundary);
                }
                await captureIgnored(surface, surface === 'detail' ? '#bpb-ascent-report-tools' : '#pbaf-bar');
                await driver.findElement(By.css('button[aria-label^="Show"][aria-label*="ignored"]')).sendKeys(Key.ENTER);
                await waitForScript(driver, 'return Boolean(document.querySelector(\'button[aria-label^="Hide"][aria-label*="ignored"]\'));', `Firefox ${surface} keyboard reveal`);
                if (surface === 'detail') {
                    assertState(await driver.executeScript('return document.querySelector("#bpb-ascent-report-content iframe") === null;'), 'Firefox restored an unsafe srcdoc frame');
                }
            }
        } finally {
            await driver.get(optionsUrl);
            await driver.executeAsyncScript(`const value = arguments[0], done = arguments[arguments.length - 1];
                browser.storage.local.remove(value.keys).then(() => browser.storage.local.set(value.local))
                    .then(() => browser.storage.sync.set(value.sync)).then(() => done(true), error => done(error.message));`, ignoredSaved);
            await driver.manage().window().setRect(verificationViewport);
        }

        await driver.get(
            `https://${fixtureHost}:${fixture.port}/climber/PeakAscents.aspx?pid=1039`,
        );
        const filterHandle = await driver.getWindowHandle();
        await driver.wait(until.elementLocated(By.id('pbaf-bar')), 10_000);
        const filterStateBefore = await driver.executeScript(`return {
      visible: [...document.querySelectorAll("table.gray tr")]
        .filter(row => row.cells.length > 1 && row.cells[0].tagName === "TD" && getComputedStyle(row).display !== "none").length,
      total: [...document.querySelectorAll("table.gray tr")]
        .filter(row => row.cells.length > 1 && row.cells[0].tagName === "TD").length,
      first: document.querySelector("table.gray tr td")?.textContent.trim(),
      controls: document.querySelectorAll(".pbaf-table-sort").length,
      resetIdle: document.querySelector('.pbaf-reset[aria-disabled="true"]')?.getClientRects().length === 1,
      labels: [...document.querySelectorAll(".pbaf-chip-label")].map(label => label.textContent),
      settingsControl: document.querySelector(".pbaf-settings-link")?.tagName,
    };`) as { controls: number; visible: number; total: unknown; resetIdle: boolean; labels: unknown; settingsControl: string; first: unknown };
        const hasBeta = await driver.findElement(By.xpath(
            '//button[contains(@class,"pbaf-chip")][.//span[normalize-space()="Has beta"]]',
        ));
        await hasBeta.sendKeys(Key.chord(Key.ALT, Key.ARROW_LEFT));
        const filterKeyboardOrder = await driver.executeScript(
            'return [...document.querySelectorAll(".pbaf-chip-label")].map(label => label.textContent);',
        );
        await hasBeta.sendKeys(Key.ENTER);
        const climberSort = await driver.findElements(By.css('.pbaf-table-sort'));
        await climberSort[0].sendKeys(Key.ENTER);
        const filterStateAfter = await driver.executeScript(`return {
      visible: [...document.querySelectorAll("table.gray tr")]
        .filter(row => row.cells.length > 1 && row.cells[0].tagName === "TD" && getComputedStyle(row).display !== "none").length,
      first: document.querySelector("table.gray tr td")?.textContent.trim(),
    };`) as { visible: number; first: unknown };
        const initialHandles = await driver.getAllWindowHandles();
        const settingsControl = await driver.findElement(By.css('.pbaf-settings-link'));
        // Firefox 152 can report the button's own count child as intercepting an
        // element click. Keyboard activation is the same trusted user route and
        // also proves this custom control remains operable without a pointer.
        await settingsControl.sendKeys(Key.ENTER);
        const openedHandles = await driver.wait(async () => {
            const handles = await driver.getAllWindowHandles();
            return handles.length === initialHandles.length + 1 ? handles : false;
        }, 10_000, 'Firefox Settings window to appear');
        let settingsHandle = (openedHandles as unknown as string[]).find((handle: string) => !initialHandles.includes(handle));
        await driver.switchTo().window(settingsHandle as string);
        await driver.wait(async () => (await driver.getCurrentUrl()).endsWith('/options/options.html#beta'), 10_000,
            'Firefox Settings destination to reach beta');
        // Settings builds its panels after load, so wait for the linked heading.
        const linkedSettingsState = await waitForScript<{ href: string; heading: string }>(driver, `
      const heading = document.querySelector('#beta-settings-heading')?.textContent;
      return heading ? { href: location.href, heading } : null;
    `, 'the linked Firefox settings heading') as { href: string; heading: string };
        const readSettingsTopology = () => driver.executeAsyncScript<SettingsTopology>((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            Promise.all([api.tabs.query({}), api.windows.getAll(), api.tabs.getCurrent()])
                .then(([tabs, windows, current]) => {
                    const source = tabs.find(tab => /\/climber\/PeakAscents\.aspx/i.test(tab.url || ''));
                    done({
                        options: current
                            ? [{ id: current.id, windowId: current.windowId, active: current.active }]
                            : [],
                        source: source ? { id: source.id, windowId: source.windowId, active: source.active } : null,
                        windowCount: windows.length,
                    });
                }, error => done({ error: String(error) }));
        });
        const activateSettings = async (activate: (control: WebElement) => Promise<unknown>, description: string) => {
            await driver.switchTo().window(settingsHandle as string);
            await driver.executeScript('location.hash = "github";');
            await driver.wait(async () => (await driver.getCurrentUrl()).endsWith('#github'), 5_000,
                `Firefox Settings reset before ${description}`);
            await driver.switchTo().window(filterHandle);
            // Switching WebDriver contexts can precede Firefox restoring the
            // document focus needed for Enter's native button activation.
            await driver.executeScript('window.focus();');
            await waitForScript(driver,
                'return document.hasFocus() && document.visibilityState === "visible";',
                `Firefox Settings source focus before ${description}`, 5_000);
            await driver.executeScript(() => {
                window.__bpbSettingsActivationEvents = [];
                if (window.__bpbSettingsActivationListening) return;
                window.__bpbSettingsActivationListening = true;
                for (const type of ['keydown', 'keyup', 'click', 'auxclick']) {
                    window.addEventListener(type, event => {
                        if (!(event.target as Element | null)?.closest?.('.pbaf-settings-link')) return;
                        const events = window.__bpbSettingsActivationEvents;
                        events.push({ at: Date.now(), type, key: (event as FixtureEvent).key, button: (event as FixtureEvent).button,
                            isTrusted: event.isTrusted, ctrlKey: (event as FixtureEvent).ctrlKey, metaKey: (event as FixtureEvent).metaKey,
                            shiftKey: (event as FixtureEvent).shiftKey, focused: document.hasFocus() });
                        if (events.length > 16) events.shift();
                    }, true);
                }
            });
            const control = await driver.findElement(By.css('.pbaf-settings-link'));
            await activate(control);
            await driver.switchTo().window(settingsHandle as string);
            const readActivation = async () => {
                const destination = await driver.getCurrentUrl();
                await driver.switchTo().window(filterHandle);
                const source = await driver.executeScript(() => ({
                    events: window.__bpbSettingsActivationEvents,
                    text: document.querySelector<FixtureElement>('.pbaf-settings-link')?.textContent,
                    title: document.querySelector<FixtureElement>('.pbaf-settings-link')?.title,
                    focused: document.hasFocus(), visibility: document.visibilityState,
                    active: document.activeElement?.className,
                }));
                await driver.switchTo().window(settingsHandle as string);
                return { destination, source };
            };
            try {
                await driver.wait(async () => (await driver.getCurrentUrl()).endsWith('#beta'), 5_000,
                    `Firefox Settings beta destination after ${description}`);
            } catch (error) {
                throw new Error(`Firefox Settings beta destination after ${description}: ${JSON.stringify({
                    ...await readActivation().catch(diagnosticError => ({ diagnosticError: diagnosticError.message })),
                    cause: (error as Error).message,
                })}`, { cause: error });
            }
            const activation = await readActivation();
            const click = (activation.source as { events: FixtureEvent[] }).events.find((event: FixtureEvent) => event.type === 'click' && event.isTrusted);
            if (description === 'modifier click') {
                assertState(click && (click.ctrlKey || click.metaKey),
                    'Firefox Settings modifier was released before its native click', activation);
            }
            if (description === 'Enter') {
                assertState(click && !click.ctrlKey && !click.metaKey && !click.shiftKey,
                    'Firefox Settings plain Enter did not produce an unmodified native click', activation);
            }
            if (description === 'middle click') {
                assertState((activation.source as { events: FixtureEvent[] }).events.some((event: FixtureEvent) => event.type === 'auxclick'
                    && event.isTrusted && event.button === 1),
                'Firefox Settings middle click did not produce a native auxiliary activation', activation);
            }
            const topology = await readSettingsTopology();
            assertState(topology.options?.length === 1,
                'Firefox Settings activation duplicated the exact options tab', topology);
            return topology;
        };
        const settingsModifier = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
        // Synchronize keyboard and pointer sources: async actions can release
        // Command/Control before the pointer's click is dispatched.
        const shortcutTopology = await activateSettings((control: WebElement) => driver.actions()
            .keyDown(settingsModifier).click(control).keyUp(settingsModifier).perform(), 'modifier click');
        const middleTopology = await activateSettings((control: WebElement) => driver.actions({ async: true })
            .move({ origin: control }).press(Button.MIDDLE).release(Button.MIDDLE).perform(), 'middle click');
        const keyboardTopology = await activateSettings((control: WebElement) => control.sendKeys(Key.ENTER), 'Enter');
        await driver.switchTo().window(settingsHandle as string);
        await driver.executeScript('location.hash = "github";');
        await driver.wait(async () => (await driver.getCurrentUrl()).endsWith('#github'), 5_000,
            'Firefox Settings reset before Shift Enter');
        const beforeNewWindow = await readSettingsTopology();
        await driver.switchTo().window(filterHandle);
        await driver.executeScript('window.focus();');
        await waitForScript(driver,
            'return document.hasFocus() && document.visibilityState === "visible";',
            'Firefox Settings source focus before Shift Enter', 5_000);
        const shiftControl = await driver.findElement(By.css('.pbaf-settings-link'));
        await driver.executeScript(`
      window.__bpbSettingsShift = null;
      document.querySelector('.pbaf-settings-link').addEventListener('keydown', event => {
        window.__bpbSettingsShift = {
          type: event.type,
          isTrusted: event.isTrusted,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          button: event.button,
        };
      }, { once: true });
    `);
        await shiftControl.sendKeys(Key.chord(Key.SHIFT, Key.ENTER));
        const shiftEvent = await driver.executeScript(`return {
      event: window.__bpbSettingsShift,
      text: document.querySelector('.pbaf-settings-link')?.textContent,
    };`);
        settingsHandle = await waitForWindowUrl(driver, `${baseUrl}options/options.html#beta`);
        let newWindowTopology!: SettingsTopology;
        try {
            newWindowTopology = await driver.wait(async () => {
                const topology = await readSettingsTopology();
                return topology.options?.[0]?.windowId !== topology.source?.windowId
                    && topology.windowCount === beforeNewWindow.windowCount + 1
                    ? topology
                    : false;
            }, 5_000) as SettingsTopology;
        } catch (error) {
            const topology = await readSettingsTopology();
            throw new Error(`Firefox Shift Settings activation did not create a window: ${JSON.stringify({
                shiftEvent,
                topology,
                beforeNewWindow,
                cause: (error as Error).message,
            })}`);
        }
        const reusedSettingsTab = [shortcutTopology, middleTopology, keyboardTopology, newWindowTopology]
            .every(state => state.options?.length === 1);
        const modifierStayedInWindow = [shortcutTopology, middleTopology]
            .every(state => state.options[0]?.windowId === state.source?.windowId);
        const shiftCreatedWindow = newWindowTopology.options[0]?.id === beforeNewWindow.options[0]?.id
            && newWindowTopology.options[0]?.windowId !== newWindowTopology.source?.windowId
            && newWindowTopology.windowCount === beforeNewWindow.windowCount + 1;
        await driver.close();
        const [remainingFilterHandle] = await driver.getAllWindowHandles();
        await driver.switchTo().window(remainingFilterHandle);
        assertState(
            filterStateBefore.controls > 1
        && filterStateBefore.visible === filterStateBefore.total
        && filterStateBefore.resetIdle
        && JSON.stringify(filterStateBefore.labels) === JSON.stringify([
            'Climbing buddies', 'GPS track', 'Trip report', 'Link', 'Has beta',
        ])
        && JSON.stringify(filterKeyboardOrder) === JSON.stringify([
            'Climbing buddies', 'GPS track', 'Trip report', 'Has beta', 'Link',
        ])
        && filterStateBefore.settingsControl === 'BUTTON'
        && linkedSettingsState.href.endsWith('/options/options.html#beta')
        && linkedSettingsState.heading === 'Ascent beta filter'
        && reusedSettingsTab && modifierStayedInWindow && shiftCreatedWindow
        && filterStateAfter.visible < filterStateBefore.visible
        && filterStateAfter.first !== filterStateBefore.first,
            'Firefox ascent filter did not preserve first-use rows, filter, and sort by keyboard',
            {
                before: filterStateBefore,
                keyboardOrder: filterKeyboardOrder,
                after: filterStateAfter,
                linkedSettingsState,
                shortcutTopology,
                middleTopology,
                keyboardTopology,
                beforeNewWindow,
                newWindowTopology,
            },
        );

        await driver.get(
            `https://${fixtureHost}:${fixture.port}/report/report.aspx?r=b&cid=900001`,
        );
        await driver.wait(until.elementLocated(By.css('#RGridView .pbaf-table-sort')), 10_000);
        const buddyStateBefore = await driver.executeScript(`return {
      labels: [...document.querySelectorAll("#RGridView .pbaf-table-sort")]
        .map(control => control.firstChild.textContent.trim()),
      betaBar: Boolean(document.getElementById("pbaf-bar")),
      firstPeak: document.querySelector("#RGridView tr:nth-child(2) td:nth-child(4)")?.textContent.trim(),
    };`) as { labels: { length: number }; betaBar: boolean; firstPeak: unknown };
        const buddyControls = await driver.findElements(By.css('#RGridView .pbaf-table-sort'));
        await buddyControls[3].click();
        const buddyStateAfter = await driver.executeScript(`return {
      firstPeak: document.querySelector("#RGridView tr:nth-child(2) td:nth-child(4)")?.textContent.trim(),
      sort: document.querySelector("#RGridView th:nth-child(4)")?.getAttribute("aria-sort"),
    };`) as { sort: string; firstPeak: unknown };
        assertState(
            buddyStateBefore.labels.length === 6
        && buddyStateBefore.betaBar === false
        && buddyStateAfter.sort === 'ascending'
        && buddyStateAfter.firstPeak !== buddyStateBefore.firstPeak,
            'Firefox Buddy List did not expose six sorter-only controls',
            { before: buddyStateBefore, after: buddyStateAfter },
        );

        const listUrl = `https://${fixtureHost}:${fixture.port}/list.aspx?lid=95005&sort=ascent&cid=900001&u=ft`;
        await driver.get(listUrl);
        await driver.wait(until.elementLocated(By.css('table.gray .pbaf-table-sort')), 10_000);
        const listStateBefore = await driver.executeScript(`const table = document.querySelector("table.gray");
    const rows = [...table.rows]
      .filter(row => row.cells.length === 8 && row.cells[0].tagName === "TD");
    return {
      labels: [...table.querySelectorAll(".pbaf-table-sort")]
        .map(control => control.firstChild.textContent.trim()),
      betaBar: Boolean(document.getElementById("pbaf-bar")),
      firstPeak: rows[0]?.cells[1].textContent.trim(),
      url: location.href,
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };`) as { labels: { length: number }; betaBar: boolean; horizontalOverflow: boolean; firstPeak: unknown; url: unknown };
        const listControls = await driver.findElements(By.css('table.gray .pbaf-table-sort'));
        await listControls[1].click();
        const listStateAfter = await driver.executeScript(`const table = document.querySelector("table.gray");
    const rows = [...table.rows]
      .filter(row => row.cells.length === 8 && row.cells[0].tagName === "TD");
    return {
      firstPeak: rows[0]?.cells[1].textContent.trim(),
      sort: table.rows[0].cells[1].getAttribute("aria-sort"),
      url: location.href,
    };`) as { sort: string; firstPeak: unknown; url: unknown };
        assertState(
            listStateBefore.labels.length === 8
        && listStateBefore.betaBar === false
        && listStateBefore.horizontalOverflow === false
        && listStateAfter.sort === 'ascending'
        && listStateAfter.firstPeak !== listStateBefore.firstPeak
        && listStateAfter.url === listStateBefore.url,
            'Firefox Peak List did not expose eight in-place sort controls',
            { before: listStateBefore, after: listStateAfter },
        );

        const ownListLinks = (await driver.findElements(By.css('#bpb-list-my-ascents'))).length;
        const otherListUrl = listUrl.replace('cid=900001', 'cid=710001');
        await driver.get(otherListUrl);
        const myAscentsLink = await driver.wait(until.elementLocated(By.css('#bpb-list-my-ascents')), 10_000);
        const myAscentsDisplay = await myAscentsLink.getCssValue('display');
        await myAscentsLink.click();
        await driver.wait(until.urlIs(listUrl), 10_000);
        await driver.wait(until.elementLocated(By.css('table.gray .pbaf-table-sort')), 10_000);
        const arrivedLinks = (await driver.findElements(By.css('#bpb-list-my-ascents'))).length;
        assertState(ownListLinks === 0 && myAscentsDisplay === 'block' && arrivedLinks === 0,
            "Firefox Peak List did not link another climber's list to your own",
            { ownListLinks, myAscentsDisplay, arrivedLinks });

        await driver.get(
            `https://${fixtureHost}:${fixture.port}/climber/ClimbListC.aspx?cid=900001&j=-1&y=9999`,
        );
        const readProfileBackupState = () => driver.executeScript(`
      const panel = document.querySelector(${JSON.stringify(surfaceSelectors.profileBackup)});
      return {
        copy: panel?.textContent || "",
        primary: panel?.querySelector(".bpb-profile-primary")?.textContent || "",
      };
    `);
        const profileBackupState = await driver.wait(async () => {
            const state = await readProfileBackupState() as { primary: string; copy: unknown };
            return state.primary === 'Back up all ascents and TRs' && /fixture\/backup/.test(state.copy as string)
                ? state
                : false;
        }, 10_000).catch(readProfileBackupState) as { primary: string; copy: unknown };
        assertState(
            profileBackupState.primary === 'Back up all ascents and TRs'
        && /fixture\/backup/.test(profileBackupState.copy as string),
            'Firefox full-profile backup surface did not mount for its verified owner',
            profileBackupState,
        );
        fixture.holdProfileLists();
        const profileReadsBefore = fixture.requests.profileListReads, profileAbortsBefore = fixture.requests.cancelledProfileReads;
        try {
            await withFirefoxContentViewport(driver, async () => {
                await driver.get(`https://${fixtureHost}:${fixture.port}/climber/ClimbListC.aspx?cid=900001&y=2024`);
                if (process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR) await mkdir(process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR, { recursive: true });
                await verifyProfilePreparation({
                    evaluate: (fn: (...values: never[]) => unknown) => driver.executeScript(webdriverScript(fn)),
                    wait: (fn: (...values: never[]) => unknown) => waitForPageFunction(driver, fn, 'Firefox profile preparation'),
                    click: (selector: string) => driver.findElement(By.css(selector)).click(),
                    key: (selector: string) => driver.findElement(By.css(selector)).sendKeys(Key.ENTER),
                    resize: (width: number, height: number) => setContentViewport(driver, { width, height }),
                    screenshot: process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR ? (name: string) => writeElementScreenshot(driver, surfaceSelectors.profileBackup,
                        path.join(process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR as string, `firefox-${name}.png`)) : null,
                    readStarted: () => waitForCondition(() => fixture.requests.profileListReads > profileReadsBefore, { description: 'Firefox held profile-list request' }),
                    readAborted: () => waitForCondition(() => fixture.requests.cancelledProfileReads > profileAbortsBefore, { description: 'Firefox cancelled profile-list transport' }),
                });
            });
        } finally {
            fixture.releaseProfileLists();
        }

        const editorUrl = `https://${fixtureHost}:${fixture.port}/climber/ascentedit.aspx?cid=900001`;
        await driver.get(editorUrl);
        await driver.wait(until.elementLocated(By.css(surfaceSelectors.editor)), 10_000);
        const editorHandle = await driver.getWindowHandle();
        const handlesBeforeDraftManager = new Set(await driver.getAllWindowHandles());
        const draftsManagerButton = await driver.findElement(By.css('.bpb-re-manage'));
        await driver.executeScript(
            "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });",
            draftsManagerButton,
        );
        await draftsManagerButton.click();
        const draftsManagerHandle = await driver.wait(async () => {
            const handles = await driver.getAllWindowHandles();
            return handles.find(handle => !handlesBeforeDraftManager.has(handle)) || false;
        }, 5_000, 'Firefox report-drafts manager window to appear');
        await driver.switchTo().window(draftsManagerHandle as string);
        // A new window handle can still point at about:blank. Wait for the
        // requested extension document and its deferred bundle before seeding.
        const draftsManagerReady = await waitForCondition(() => driver.executeScript<{ url: string; ready?: unknown }>(
            webdriverScript(readDraftsManagerReadiness, `${baseUrl}options/drafts.html`),
        ), {
            description: 'the Firefox standalone drafts manager destination to finish loading',
            timeoutMs: 5_000,
            isReady: state => state.ready,
        });
        const draftsManagerUrl = draftsManagerReady.url;
        // The manager is its own page, so this also proves the standalone page
        // boots in Firefox: its own bundle and the shared theme bootstrap.
        // Seeding from the manager's own page proves the standalone page renders a
        // draft and still picks up a write made while it is open. report-drafts only
        // accepts <cid>:new | a<aid> | p<pid>, so the key has to be a real one.
        const draftsManagerState = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      browser.storage.local.set({
        "bpbReportDraft:900001:a4242": {
          text: "Standalone drafts page verification",
          mode: "rich",
          savedAt: Date.now(),
          label: { peak: "Verification Peak", date: "7/30/2026" }
        }
      }).then(async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline && !document.querySelector(".drafts-list li")) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        done({
          heading: document.querySelector("h1")?.textContent,
          rows: document.querySelectorAll(".drafts-list li").length,
          title: document.querySelector(".drafts-list .draft-title")?.textContent,
          sidebar: !!document.querySelector(".side-nav")
        });
      });`) as { heading: string; rows: number; title: unknown; sidebar: boolean };
        assertState(
            draftsManagerUrl === `${baseUrl}options/drafts.html`
        && draftsManagerState.heading === 'Trip report drafts'
        && draftsManagerState.rows === 1
        && /Verification Peak/.test((draftsManagerState.title as string) || '')
        && draftsManagerState.sidebar === false,
            'Firefox report editor did not open a working standalone drafts manager',
            { draftsManagerUrl, draftsManagerState },
        );
        await driver.close();
        await driver.switchTo().window(editorHandle);
        await driver.navigate().refresh();
        await driver.wait(until.elementLocated(By.css(surfaceSelectors.editor)), 10_000);

        await driver.findElement(By.id('GPXUpload')).sendKeys(fixture.gpxPath);
        const uploadState = await waitForScript<{
            date: string;
            today: string;
            label?: string;
            ariaLabel: string;
            nativePreviewHidden: boolean;
        }>(driver, `
      const process = document.querySelector(".bpb-process-button");
      const date = document.getElementById("DateText")?.value || "";
      const now = new Date();
      const pad = value => String(value).padStart(2, "0");
      const today = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
      return process ? {
        date,
        today,
        label: process.textContent,
        ariaLabel: process.getAttribute("aria-label"),
        nativePreviewHidden: document.getElementById("GPXPreview")
          ?.classList.contains("bpb-native-preview-hidden") || false,
      } : false;
    `, 'the Firefox GPX Process affordance');
        assertState(
            uploadState.date === uploadState.today
        && /Process/.test(uploadState.label || '')
        && uploadState.ariaLabel === 'Process the chosen GPX and fill this form'
        && uploadState.nativePreviewHidden,
            'Firefox did not autofill the ascent date and swap trusted GPX selection to Process',
            uploadState,
        );
        const creditState = await waitForScript<{ href: string; nativeForm: boolean }>(driver, `
      const link = document.querySelector("#bpb-report-editor a[href*='better-peakbagger']");
      const textarea = document.getElementById("JournalText");
      return link && textarea?.value.includes(link.href) ? {
        href: link.href,
        serialized: textarea.value,
        nativeForm: textarea.form?.id || null,
      } : false;
    `, 'the Firefox report credit');
        assertState(
            creditState.href === storeUrls.firefox && creditState.nativeForm,
            'Firefox report credit or native form ownership was wrong',
            creditState,
        );
        await driver.manage().window().setRect({ width: 520, height: 760 });
        const editorErrorState = await driver.executeScript(`
      document.body.style.fontSize = '200%';
      const mode = [...document.querySelectorAll('.bpb-re-mode')]
        .find(button => button.textContent === 'Rich text');
      mode?.click();
      document.querySelector('[aria-label="Insert image"]')?.click();
      document.querySelector('.bpb-re-imagebox .bpb-re-linkapply')?.click();
      const input = document.querySelector('[aria-label="Image URL (HTTPS)"]');
      const error = document.getElementById(input?.getAttribute('aria-errormessage'));
      const boxRect = input?.closest('.bpb-re-imagebox')?.getBoundingClientRect();
      const errorRect = error?.getBoundingClientRect();
      const style = input && getComputedStyle(input);
      return {
        invalid: input?.getAttribute('aria-invalid'),
        focused: document.activeElement === input,
        errorRole: error?.getAttribute('role'),
        errorText: error?.textContent || '',
        errorWrapsInside: Boolean(boxRect && errorRect)
          && errorRect.left >= boxRect.left - 1
          && errorRect.right <= boxRect.right + 1
          && errorRect.bottom <= boxRect.bottom + 1,
        panelOverflow: input.closest('.bpb-re-imagebox').scrollWidth
          > input.closest('.bpb-re-imagebox').clientWidth,
        outlineStyle: style?.outlineStyle,
        outlineWidth: style?.outlineWidth,
        outlineOffset: style?.outlineOffset,
      };
    `) as { invalid: string; focused: unknown; errorRole: string; errorText: string; errorWrapsInside: unknown; panelOverflow: unknown; outlineStyle: string; outlineWidth: string; outlineOffset: string };
        assertState(editorErrorState.invalid === 'true' && editorErrorState.focused
            && editorErrorState.errorRole === 'alert'
            && editorErrorState.errorText === 'Enter an image URL.'
            && editorErrorState.errorWrapsInside && !editorErrorState.panelOverflow
            && editorErrorState.outlineStyle === 'solid'
            && editorErrorState.outlineWidth === '2px'
            && editorErrorState.outlineOffset === '2px',
        'Firefox 200%-text image error was inaccessible or clipped', editorErrorState);
        const correctedEditorErrorState = await driver.executeScript(`
      const input = document.querySelector('[aria-label="Image URL (HTTPS)"]');
      input.value = 'https://example.com/signed?token=1';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.body.style.fontSize = '';
      return {
        invalid: input.hasAttribute('aria-invalid'),
        errorRelation: input.hasAttribute('aria-errormessage'),
        errorHidden: document.getElementById('bpb-re-image-error')?.hidden,
      };
    `) as { invalid: unknown; errorRelation: unknown; errorHidden: unknown };
        assertState(!correctedEditorErrorState.invalid
            && !correctedEditorErrorState.errorRelation && correctedEditorErrorState.errorHidden,
        'Firefox corrected image field retained stale error semantics', correctedEditorErrorState);
        await driver.manage().window().setRect(verificationViewport);
        await driver.executeScript(`
      const mode = label => [...document.querySelectorAll('.bpb-re-mode')].find(button => button.textContent === label);
      mode('Plain').click();
      const textarea = document.getElementById('JournalText');
      textarea.value = '[img src="' + location.origin + '/caption-photo.svg" alt="Ridge" width="320" height="200"]';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      mode('Rich text').click();
    `);
        await waitForScript(driver, 'return document.querySelector(\'.bpb-re-image-resize img\')?.naturalWidth === 640;', 'Firefox caption image');
        await driver.findElement(By.css('.bpb-re-caption-placeholder')).click();
        await driver.actions({ async: true }).sendKeys('North ridge caption').perform();
        await waitForScript(driver, 'return document.querySelector(\'.bpb-re-surface figcaption\')?.textContent === \'North ridge caption\';', 'Firefox caption typing');
        await driver.actions({ async: true }).sendKeys(Key.ENTER).sendKeys('After the photo').perform();
        await driver.findElement(By.css(surfaceSelectors.reportPhoto)).click();
        await driver.actions({ async: true }).sendKeys(Key.ARROW_UP).sendKeys('Before the photo').perform();
        for (const [backward, forward] of [[Key.ARROW_UP, Key.ARROW_DOWN], [Key.ARROW_LEFT, Key.ARROW_RIGHT]]) {
            await driver.findElement(By.css(surfaceSelectors.reportPhoto)).click();
            await driver.actions({ async: true }).sendKeys(backward).perform();
            await waitForScript(driver, "return getSelection()?.anchorNode?.textContent === 'Before the photo';", 'Firefox prose before image');
            await driver.actions({ async: true }).sendKeys(forward).perform();
            await waitForScript(driver, "return !!document.querySelector('.bpb-re-surface figure.ProseMirror-selectednode');", 'Firefox selected figure');
            await driver.actions({ async: true }).sendKeys(forward).perform();
            await waitForScript(driver, "return getSelection()?.anchorNode?.textContent === 'After the photo';", 'Firefox prose after image');
        }

        await driver.executeScript(`
      [...document.querySelectorAll('.bpb-re-mode')].find(button => button.textContent === 'Markdown').click();
    `);
        await waitForScript(driver, 'return document.querySelector(\'.bpb-re-preview figcaption\')?.textContent === \'North ridge caption\';', 'Firefox Markdown caption preview');
        await driver.executeScript(`
      [...document.querySelectorAll('.bpb-re-mode')].find(button => button.textContent === 'Rich text').click();
    `);
        const captionScreenshot = process.env.BPB_VERIFY_FIREFOX_CAPTION_SCREENSHOT
            || path.join(root, 'tmp/report-photos/firefox-caption.png');
        await mkdir(path.dirname(captionScreenshot), { recursive: true });
        await waitForScript(driver, `return document.querySelector('${surfaceSelectors.reportPhoto}')?.naturalWidth === 640;`, 'Firefox restored caption image');
        const captionScrollGaps = await driver.executeScript(`
      const startY = scrollY;
      const result = [];
      for (let y = 0; y <= document.documentElement.scrollHeight; y += 137) {
        scrollTo(0, y);
        const figure = document.querySelector('.bpb-re-surface figure');
        if (!figure) throw new Error('Missing caption figure');
        const image = figure.querySelector('.bpb-re-image-resize img').getBoundingClientRect();
        const caption = figure.querySelector('figcaption').getBoundingClientRect();
        result.push({ y: scrollY, gap: caption.top - image.bottom });
      }
      scrollTo(0, startY);
      return result;
    `) as unknown[];
        // Firefox rectangle subtraction can differ by 1/65536 CSS pixel after scrolling.
        assertState(captionScrollGaps.length > 0
            && (captionScrollGaps as unknown as { gap: number }[]).every(({ gap }: { gap: number }) => Number.isFinite(gap) && gap >= -0.01),
        'Firefox caption overlaps its image after scrolling', captionScrollGaps);
        const captionState = await waitForScript<{
            ready: boolean;
            text: string;
            below: boolean;
            width: number;
            imageWidth: number;
            source: string;
        }>(driver, `
      const figure = document.querySelector('.bpb-re-surface figure');
      if (!figure) return false;
      const image = figure.querySelector('.bpb-re-image-resize img').getBoundingClientRect();
      const caption = figure.querySelector('figcaption').getBoundingClientRect();
      const text = figure.querySelector('figcaption').textContent;
      const source = document.getElementById('JournalText').value;
      const below = caption.top + 0.01 >= image.bottom;
      return { ready: text === 'North ridge caption' && below
          && Math.abs(caption.width - image.width) <= 2 && image.width >= 319
          && source.includes('[figcaption]North ridge caption') && source.includes('After the photo'),
        text, width: caption.width, imageWidth: image.width, below,
        imageBottom: image.bottom, captionTop: caption.top, captionHeight: caption.height, source };
    `, 'Firefox caption round trip', 15_000, state => state?.ready).catch(async error => {
            await writeElementScreenshot(driver, '#bpb-report-editor', captionScreenshot)
                .catch(screenshotError => console.error('Caption failure screenshot:', screenshotError));
            throw error;
        });
        assertState(captionState.text === 'North ridge caption' && captionState.below
            && Math.abs(captionState.width - captionState.imageWidth) <= 2
            && captionState.imageWidth >= 319 && /\[figcaption\]North ridge caption/.test(captionState.source)
            && captionState.source.includes('After the photo'), 'Firefox caption lost text, image association or geometry', captionState);
        await writeElementScreenshot(driver, '#bpb-report-editor', captionScreenshot);
        const mediaResizeState = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const mode = (label: string) => [...document.querySelectorAll<FixtureElement>('.bpb-re-mode')]
                .find(button => button.textContent === label);
            mode('Plain')?.click();
            const textarea = document.getElementById('JournalText');
            const source = '[video src="https://media.example.com/verify.mp4" width="320" height="180"][/video]';
            (textarea as HTMLTextAreaElement).value = source;
            textarea!.dispatchEvent(new Event('input', { bubbles: true }));
            mode('Rich text')?.click();
            const deadline = Date.now() + 5000;
            const start = () => {
                const media = document.querySelector<FixtureElement>('.bpb-re-video-resize video');
                const handle = document.querySelector<FixtureElement>('[aria-label="Resize video"]');
                if ((!media || !handle) && Date.now() < deadline) {
                    setTimeout(start, 25);
                    return;
                }
                if (!media || !handle) {
                    done({ error: 'media node view did not mount' });
                    return;
                }
                const rect = media.getBoundingClientRect();
                const pointer = (type: string, x: number, y: number) => new globalThis.PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId: 17,
                    pointerType: 'touch',
                    button: type === 'pointerdown' ? 0 : -1,
                    buttons: type === 'pointermove' ? 1 : 0,
                    clientX: x,
                    clientY: y,
                });
                handle.dispatchEvent(pointer('pointerdown', rect.right, rect.bottom));
                const move = pointer('pointermove', rect.right - 80, rect.bottom - 45);
                document.dispatchEvent(move);
                document.dispatchEvent(pointer('pointercancel', rect.right - 80, rect.bottom - 45));
                handle.dispatchEvent(pointer('lostpointercapture', rect.right - 80, rect.bottom - 45));
                document.dispatchEvent(pointer('pointerup', rect.right - 80, rect.bottom - 45));
                const finish = () => {
                    const serialized = (textarea as HTMLTextAreaElement).value;
                    if (!/width="240" height="135"/.test(serialized) && Date.now() < deadline) {
                        setTimeout(finish, 25);
                        return;
                    }
                    const mediaRect = media.getBoundingClientRect();
                    const handleRect = handle.getBoundingClientRect();
                    const result = {
                        serialized,
                        resizeState: handle.closest<FixtureElement>('[data-resize-container]')?.dataset.resizeState,
                        handleWidth: handleRect.width,
                        handleHeight: handleRect.height,
                        belowNativeControls: handleRect.top >= mediaRect.bottom - 1,
                        touchAction: globalThis.getComputedStyle(handle).touchAction,
                        movePrevented: move.defaultPrevented,
                    };
                    done(result);
                };
                finish();
            };
            start();
        }) as { serialized: unknown; resizeState: string; handleWidth: number; handleHeight: number; belowNativeControls: unknown; touchAction: string; movePrevented: unknown };
        assertState(
            /width="240" height="135"/.test((mediaResizeState.serialized as string) || '')
        && mediaResizeState.resizeState === 'false'
        && mediaResizeState.handleWidth >= 43.5
        && mediaResizeState.handleHeight >= 43.5
        && mediaResizeState.belowNativeControls
        && mediaResizeState.touchAction === 'none'
        && mediaResizeState.movePrevented,
            'Firefox touch media resizing did not commit, clear, or separate its target',
            mediaResizeState,
        );
        const editorSurface = await driver.findElement(By.css('.bpb-re-surface'));
        await editorSurface.click();
        const modifier = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
        await driver.actions({ async: true })
            .keyDown(modifier).sendKeys('z').keyUp(modifier).perform();
        const mediaUndoState = await waitForScript<{ value?: string }>(driver, `
      const value = document.getElementById('JournalText')?.value || '';
      return /width="320" height="180"/.test(value) ? { value } : false;
    `, 'Firefox one-step media resize Undo');
        assertState(
            /width="320" height="180"/.test(mediaUndoState.value || ''),
            'Firefox media resize did not Undo in one native shortcut',
            mediaUndoState,
        );
        await driver.actions({ async: true })
            .keyDown(modifier).sendKeys('a').keyUp(modifier).sendKeys(Key.BACK_SPACE).perform();
        await editorSurface.sendKeys('Cross-browser ');
        await driver.actions({ async: true })
            .keyDown(modifier).sendKeys('b').keyUp(modifier)
            .sendKeys('bold')
            .keyDown(modifier).sendKeys('b').keyUp(modifier)
            .sendKeys('.')
            .perform();
        // An async action can return before its last key lands, so wait for the whole
        // string; a wrong serialization still times out here or fails the assertion.
        const editorTypedState = await waitForScript<{ value: string }>(
            driver,
            "const value = document.getElementById('JournalText')?.value || ''; return value.includes('Cross-browser') && value.endsWith('.') ? { value } : false;",
            'Firefox editor serialization',
        );
        assertState(
            /Cross-browser \[b\]bold\[\/b\]\./.test(editorTypedState.value),
            'Firefox real bold input did not serialize synchronously',
            editorTypedState,
        );
        await waitForScript(
            driver,
            "return /Draft saved on this device/.test(document.querySelector('.bpb-re-status')?.textContent || '');",
            'the Firefox local report draft',
        );
        await driver.navigate().refresh();
        await driver.wait(until.elementLocated(By.css('.bpb-re-draft')), 10_000);

        await driver.get(new URL('popup/popup.html', baseUrl).href);
        const popupState = await waitForScript<string>(driver, `
      const text = document.getElementById("state")?.textContent || "";
      return /Open an activity to begin/.test(text) ? text : false;
    `, 'the Firefox popup worker status');
        assertState(
            /Garmin Connect or Strava/.test(popupState),
            'Firefox popup did not query its real active tab and render the worker response',
            popupState,
        );

        const controlHandle = await driver.getWindowHandle();
        const sourceTabId = await driver.executeAsyncScript((done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.tabs.query({ active: true, currentWindow: true })
                .then(([tab]) => done(tab?.id ?? null), error => done({ error: String(error) }));
        });
        assertState(Number.isInteger(sourceTabId), 'Firefox draft source tab identity was unavailable', sourceTabId);
        const seededJob = createSyntheticCaptureJob(sourceTabId);
        const seededPayload = createSyntheticCapturePayload(seededJob);
        const opened = await driver.executeAsyncScript((job: FixtureRecord, payload: FixtureRecord, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.storage.session.set({
                bpbCaptureJobs: { [job.sourceTabId as number]: job },
                bpbDraftTabs: {},
                [payload.key as string]: payload.value,
            }).then(() => api.runtime.sendMessage({
                type: 'CAPTURE_OPEN_DRAFTS',
                tabId: job.sourceTabId,
                selectedIds: [2829],
            })).then(async reply => {
                const tab = reply?.tabIds?.length ? await api.tabs.get(reply.tabIds[0]) : null;
                done({ reply, tab });
            }).catch(error => done({ error: String(error) }));
        }, seededJob, seededPayload) as { reply: { tabIds: unknown; groupWarning: unknown }; tab: { groupId: unknown } };
        const draftTabId = (opened.reply as { tabIds?: number[] } | undefined)?.tabIds?.[0];
        assertState(
            Number.isInteger(draftTabId),
            'Firefox worker did not create a draft tab',
            opened,
        );
        assertState(
            opened.reply?.groupWarning || Number(opened.tab?.groupId) >= 0,
            'Firefox draft tab was neither grouped nor reported honestly',
            opened,
        );

        const draftHandle = await driver.wait(async () => {
            const handles = await driver.getAllWindowHandles();
            return handles.find(handle => handle !== controlHandle) || false;
        }, 10_000);
        await driver.switchTo().window(draftHandle as string);
        const workerDraftUrl = await driver.wait(async () => {
            const current = await driver.getCurrentUrl();
            return /peakbagger\.com\/climber\/ascentedit\.aspx\?pid=2829&cid=900001/i.test(current)
                ? current
                : false;
        }, 10_000);
        assertState(
            /peakbagger\.com\/climber\/ascentedit\.aspx\?pid=2829&cid=900001/i.test(workerDraftUrl as string),
            'Firefox worker did not navigate the draft tab to its bound peak and climber',
            workerDraftUrl,
        );
        await driver.switchTo().window(controlHandle);

        const wrongDraftUrl = `https://${fixtureHost}:${fixture.port}/climber/ascentedit.aspx?pid=999&cid=900001`;
        await driver.executeAsyncScript((tabId: number, url: string, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            api.tabs.update(tabId, { url }).then(() => done(true), error => done({ error: String(error) }));
        }, draftTabId, wrongDraftUrl);
        await driver.switchTo().window(draftHandle as string);
        await driver.wait(async () => (await driver.getCurrentUrl()) === wrongDraftUrl, 10_000);
        const mismatch = await driver.wait(until.elementLocated(By.id('bpb-draft-banner')), 10_000).then(
            element => element.getText(),
        );
        assertState(
            /does not match its prepared ascent draft/.test(mismatch)
        && fixture.requests.previewPosts === 0,
            'Firefox worker accepted the wrong peak identity',
            { mismatch, requests: fixture.requests },
        );

        const correctDraftUrl = `https://${fixtureHost}:${fixture.port}/climber/ascentedit.aspx?pid=2829&cid=900001`;
        await driver.get(correctDraftUrl);
        try {
            await waitForCondition(() => fixture.requests.previewPosts === 1, {
                description: 'the Firefox draft GPS Preview POST',
                timeoutMs: 15_000,
            });
        } catch (error) {
            const pageState = await driver.executeScript(`return {
        url: location.href,
        banner: document.getElementById("bpb-draft-banner")?.textContent || null,
        date: document.getElementById("DateText")?.value || null,
        files: document.getElementById("GPXUpload")?.files?.length ?? null,
      };`).catch(readError => ({ error: String(readError) }));
            throw new Error(`Firefox draft Preview did not submit: ${JSON.stringify({
                requests: fixture.requests,
                pageState,
            })}`, { cause: error });
        }
        await waitForScript(
            driver,
            "return /Preview is ready/.test(document.getElementById('bpb-draft-banner')?.textContent || '');",
            'the completed Firefox draft banner',
        );
        assertState(
            fixture.requests.previewPosts === 1
        && fixture.requests.savePosts === 0
        && (fixture.requests.lastPreview as FixtureRecord | null)?.attachedGpx
        && (fixture.requests.lastPreview as FixtureRecord | null)?.dateFilled
        && (fixture.requests.lastPreview as FixtureRecord | null)?.suffixBlank,
            'Firefox draft handoff did not attach/fill/Preview exactly once',
            fixture.requests,
        );

        await driver.switchTo().window(controlHandle);
        const privateState = await driver.executeAsyncScript((sourceId: number, draftId: string, payloadKey: string, done: (result?: unknown) => void) => {
            const api = globalThis.browser || globalThis.chrome;
            (api.storage.session.get(['bpbCaptureJobs', 'bpbDraftTabs', payloadKey]) as Promise<Record<string, Record<string, unknown>>>).then(values => done({
                job: values.bpbCaptureJobs?.[sourceId] || null,
                draft: values.bpbDraftTabs?.[draftId] || null,
                payload: values[payloadKey],
            }), error => done({ error: String(error) }));
        }, sourceTabId, draftTabId, seededPayload.key) as { job: { phase: string; payloadKey: unknown }; payload: unknown; draft: { complete: boolean; previewStarted: boolean } };
        assertState(
            privateState.job?.phase === 'previewed'
        && privateState.job?.payloadKey === undefined
        && (privateState.payload === undefined || privateState.payload === null)
        && privateState.draft?.complete === true
        && privateState.draft?.previewStarted === true,
            'Firefox worker did not complete the exactly-once handoff',
            privateState,
        );
        await driver.switchTo().window(draftHandle as string);
        await driver.close();
        await driver.switchTo().window(controlHandle);

        await verifySignedOutExtension({
            configure: async (source: string) => {
                await driver.get(optionsUrl);
                await driver.executeScript(webdriverScript(prepareSignedOut, source));
            },
            navigate: () => driver.get(`https://${fixtureHost}:${fixture.port}/Peak.aspx?pid=2296&signed-out=1`),
            evaluate: (fn: (...values: never[]) => unknown) => driver.executeScript(webdriverScript(fn)),
            wait: (fn: (...values: never[]) => unknown) => waitForPageFunction(driver, fn, 'Firefox signed-out smoke'),
            press: (selector: string, key: string) => driver.findElement(By.css(selector)).sendKeys(key === 'Enter' ? Key.ENTER : key),
            readFavorites: async () => {
                await driver.get(optionsUrl);
                return driver.executeScript('return browser.storage.local.get("bpbFavoriteClimbers").then(values => values.bpbFavoriteClimbers.entries);');
            },
            requests: fixture.requests,
        });
        verificationSummary = {
            verification: 'extension', browser: capabilities.getBrowserName(), version: capabilities.getBrowserVersion(),
            hidden: true, viewport: verificationViewport, bfcache: firefoxBfcacheResult,
        };
    } catch (error) {
        primaryError = error as null;
    }
    if (primaryError && fixture) await retainBrowserFailure({
        driver, fixtureOrigin: `https://${fixtureHost}:${fixture.port}`, extensionBaseUrl: extensionEvidenceBaseUrl,
    } as unknown as Parameters<typeof retainBrowserFailure>[0]);
    await resources.dispose(primaryError);
    console.log(JSON.stringify({ ...verificationSummary, teardown: 'passed' }));
}

main().catch(error => {
    console.error(`Firefox extension verification failed: ${error.stack || (error as Error).message}`);
    process.exitCode = 1;
});
