/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/* eslint-disable @typescript-eslint/no-shadow -- page-world callbacks take the outer value as their argument. */
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Loads the REAL unpacked extension in hidden Chrome and drives a local
// Peakbagger stand-in, so the actual manifest decides script order and worlds.
//
// This covers what nothing else does. npm test evaluates the built bundles in
// jsdom, so it cannot see how a browser interprets manifest order and worlds.
// scripts/verify-terrain-visual.mts provides storage and bridge-protocol stubs,
// so it does not exercise the real cross-world bridge. The worker also has to
// boot through the manifest's single bundled background entry. Two shipped
// regressions lived in exactly those blind spots.
//
// Browser notes, both learned the hard way:
//   - Chrome *stable* 137+ refuses --load-extension. Use Chrome for Testing,
//     which Playwright installs.
//   - Playwright's default headless is chrome-headless-shell, a separate binary
//     with no extension support at all. channel:'chromium' + headless:true runs
//     full Chrome for Testing in new headless, which does load extensions. CI
//     may provide an exact full Chrome for Testing binary through CHROME_BIN.
//
// Hidden: no window is shown and the user's browser/profile is never touched.

import { mkdir, readFile, realpath } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createBrowserFixtureServer,
    createFailureCollector,
    createScaleAnalyzerGpx,
    createSyntheticCaptureJob,
    createSyntheticCapturePayload,
    installAnalyzerBfcacheProbe,
    readAnalyzerBfcacheState,
    readAnalyzerChartState,
    patchVerificationSettings,
    waitForAnalyzerDarkFocus,
    readDraftsManagerReadiness,
    readScaleChartState,
    readSunCalculatorGeometry,
    readPeakSunPlacement,
    storeUrls,
    surfaceSelectors,
    verificationViewport,
    waitForCondition,
    waitForBuddyHelperCleanup,
    waitForBuddyReportCache,
    waitForPageCondition
} from './browser-verification-fixtures.mts';
import { suspectSegments, segmentsGpx } from '../test/helpers/suspect-gpx.mts';
import { verifyGpxSegments } from './verify-gpx-segments.mts';
import { verifySettingsNavigation, readDisconnectedGithubControls } from './verify-settings-navigation.mts';
import { verifyClimberMembership } from './verify-climber-membership.mts';
import { verifyClimberHoverCard } from './verify-climber-hover-card.mts';
import { prepareSignedOut, verifySignedOutExtension } from './signed-out-extension-verification.mts';
import { verifyProfilePreparation } from './verify-profile-preparation.mts';
import { readCompressedGpxFixture } from '../test/helpers/gpx-fixtures.mts';
import { createResourceStack } from './resource-stack.mts';
import { retainBrowserFailure, watchFixtureRequests } from './browser-verification-evidence.mts';
import { assertChromeLaunchAllowed } from './chrome-launch-guard.mts';
import { assertPeakMapLinks, readPeakMapLinks } from './peak-map-links-verification.mts';
import { assertVerificationBrowser } from './verification-browser-identity.mts';
import { installBuddyTabDiagnostics } from './buddy-tab-diagnostics.mts';
import { waitForRichTableCellSelection, waitForRichTableInput } from './report-table-selection.mts';
import { observeTerrainFrameCreation } from './terrain-frame-creation.mts';
import { LIVE_PEAKS_REQUEST, type LivePeakReply } from '../src/maps/standalone/peak-map-markers.ts';

import type { BrowserContext, ConsoleMessage, Download, JSHandle, Locator, Page } from 'playwright';

// Page-world callbacks run against fixtures whose markup this script owns, so a
// lookup is treated as the union of the elements these checks actually read.
type PageElement = HTMLElement & HTMLInputElement & HTMLAnchorElement & HTMLImageElement & HTMLTableElement & HTMLTableRowElement & { contentWindow: Window };
// The stored shapes these checks read back. Every value is optional because a
// check commonly polls until the record appears.
interface StoredBuddyEntry { cid: number; [field: string]: unknown }
interface StoredRecords {
    bpbSettings: Record<string, string | number | boolean | null | undefined> & { units?: string; mapRouteColor?: string };
    bpbImgbbAuth: { key?: string }; bpbFavoriteClimbers: { entries: StoredBuddyEntry[]; [field: string]: unknown }; bpbBetaSettingsTabs: Record<number, unknown>; bpbCaptureJobs: Record<number, unknown>; bpbDraftTabs: Record<number, unknown>; bpbBuddyCache: { entries: StoredBuddyEntry[]; ownerCid: number; [field: string]: unknown };
    bpbDeviceSettings: { settings: Record<string, number> }; [key: string]: never | object | undefined;
}

// Playwright deserializes page results as untyped JSON; the checks assert on them directly.
type PageResult = Awaited<ReturnType<JSHandle['jsonValue']>>;

// Instrumentation these checks plant in page and worker globals.
declare global {
    interface Window {
        __bpbNativeFetch: typeof fetch; __bpbBuddyRequests: number; __bpbBuddyRequestTimes: number[]; __bpbBuddyHelperReads: object[];
        __bpbNativeTabMessage: typeof chrome.tabs.sendMessage; __bpbBuddyNativeRuntimeMessage: typeof chrome.runtime.sendMessage;
        __bpbNativeRuntimeSendMessage: typeof chrome.runtime.sendMessage; __bpbReleaseMissingBuddyWorker: () => void;
        __bpbBuddyTabDiagnostics: { restore(): void; events: object[] }; __bpbBuddyNativeCreate: typeof chrome.tabs.create;
        __bpbMirrorBuddyRequests: number; __bpbHeldReplacement: ((response: object) => void) | null; __bpbReplacementDismissals: number;
        __bpbReplacementWasHidden: boolean | string; __bpbReplacementObserver: MutationObserver;
        __bpbThemeStartupProbe: { addedStyles: string[]; firstFrame: { theme: string | null; background: string } | null };
        __bpbSettingsPushes: { settings?: Record<string, unknown> }[]; __bpbScaleFrameGaps: number[]; __bpbResetScaleFrameGaps: () => void;
        __bpbReportActivationProbe: unknown[]; __bpbScaleChart: unknown; __bpbTerrain: unknown; __bpbTerrainProbe: unknown; __bpbTerrainFrame: unknown;
        __bpbPeakTerrainInit: unknown; __bpbPeakBigMapTerrainInit: unknown;
    }
    var __bpbMaxCardsPerPhoto: number;
    var Chart: { getChart(canvas: unknown): { data: { datasets: { data: { _raw?: unknown }[] }[] }; [member: string]: unknown } };
    var BPBPeakbaggerPage: { accountEvidence(): unknown; request(id: string, url: string, resource: string): unknown };
    var __bpbIgnoredGithub: { head: number; proposals: Map<string, { path: string; content: string }[]>; commits: Map<string, string>;
        files: Record<string, string>; race?: boolean; contains: typeof chrome.permissions.contains };
    var __bpbSliderEvents: { input: number; change: number };
    var __bpbForgedAuthorization: Promise<unknown>;
    var __bpbIgnoredOriginalFetch: typeof fetch;
}


assertChromeLaunchAllowed();

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The unpacked extension is the built bundle tree, not the source root.
const dist = process.env.BPB_VERIFY_EXTENSION_SOURCE
    ? path.resolve(process.env.BPB_VERIFY_EXTENSION_SOURCE)
    : path.join(root, 'dist');
// Keep the normal verifier synthetic and self-contained. An explicit source
// swaps in a real repository-owned image and representative annotations when
// regenerating the Photo Topos showcase through the same packaged surface.
const photoShowcaseSource = process.env.BPB_VERIFY_PHOTO_SHOWCASE_SOURCE
    ? path.resolve(process.env.BPB_VERIFY_PHOTO_SHOWCASE_SOURCE)
    : null;
const chromeBinary = process.env.CHROME_BIN
    ? path.resolve(process.env.CHROME_BIN)
    : null;
const buddyScreenshotDir = process.env.BPB_VERIFY_BUDDY_SCREENSHOTS_DIR
    ? path.resolve(process.env.BPB_VERIFY_BUDDY_SCREENSHOTS_DIR) : null;
let launcher: typeof import('./verification-launch.mts');
try {
    launcher = await import('./verification-launch.mts');
} catch (error) {
    // Only a missing Playwright install gets the install hint; a broken
    // launcher module must surface its own error.
    const missing = error as NodeJS.ErrnoException;
    if (missing.code !== 'ERR_MODULE_NOT_FOUND' || !/'playwright'/.test(missing.message)) throw error;
    console.error('This check needs Playwright: npm install && npx playwright install chromium');
    process.exit(1);
}

const resources = createResourceStack();
let profile!: string;
let fixture!: Awaited<ReturnType<typeof createBrowserFixtureServer>>;
let setupError = null;
try {
    profile = await launcher.createVerificationRoot(resources, 'better-peakbagger-extension-', 'Chrome verification profile');
    const capitolRegressionGpx =
        await readCompressedGpxFixture('capitol-2021-segment-order.gpx.gz.b64');
    fixture = await createBrowserFixtureServer({
        temporaryRoot: profile,
        analyzerGpx: capitolRegressionGpx,
        analyzerGpxByCase: { scale: createScaleAnalyzerGpx(), suspect: segmentsGpx(suspectSegments()) },
        analyzerDelayMs: Math.max(0, Number(process.env.BPB_VERIFY_ANALYZER_DELAY_MS) || 0),
    } as never);
    resources.defer('Chrome browser fixture', () => fixture.close());
} catch (error) {
    setupError = error;
}
if (setupError) await resources.dispose(setupError as never);
const port = fixture!.port;
const buddyListFixture = await resources.guard(readFile(
    path.join(root, 'test', 'fixtures', 'pages', 'report-buddy-list.html'),
    'utf8',
));
const ascentEditFixture = await resources.guard(readFile(
    path.join(root, 'test', 'fixtures', 'pages', 'climber-ascentedit.html'),
    'utf8',
));

const failureCollector = createFailureCollector();
const { failures, check } = failureCollector;

// The dark site's global button rules used to paint the entire 44px media
// touch target, leaving an unexplained square beside its tiny corner dot.
const verifyMediaResizeAppearance = async (page: Page, handle: Locator) => {
    const originalTheme = await page.locator('html').getAttribute('data-bpb-theme');
    try {
        for (const theme of ['light', 'dark']) {
            await page.locator('html').evaluate((html: Element, value: string) => {
                (html as HTMLElement).dataset.bpbTheme = value;
            }, theme);
            await handle.hover();
            const appearance = await handle.evaluate((element: HTMLElement) => {
                const style = getComputedStyle(element);
                const icon = getComputedStyle(element, '::before');
                return {
                    label: element.getAttribute('aria-label'),
                    background: style.backgroundColor,
                    border: style.borderWidth,
                    shadow: style.boxShadow,
                    icon: icon.maskImage,
                    iconWidth: icon.width,
                    iconRight: icon.right,
                    iconBottom: icon.bottom,
                };
            });
            check(appearance.background === 'rgba(0, 0, 0, 0)'
                && appearance.border === '0px' && appearance.shadow === 'none'
                && appearance.icon !== 'none' && appearance.iconWidth === '20px'
                && appearance.iconRight === '12px' && appearance.iconBottom === '12px',
            `${theme} media resize should show a centered icon without button chrome: ${JSON.stringify(appearance)}`);
        }
    } finally {
        await page.locator('html').evaluate((html: Element, theme: string | null) => {
            if (theme === null) html.removeAttribute('data-bpb-theme');
            else (html as HTMLElement).dataset.bpbTheme = theme;
        }, originalTheme);
    }
};

const readDownloadText = async (download: Download) => {
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8');
};

let context!: BrowserContext;
let requestEvidence;
let primaryError = null;
let chromeBfcacheResult = null;
try {
    context = await launcher.launchVerificationChrome(resources, 'Chrome verification context', profile, {
        chromeBinary: chromeBinary ?? undefined,
        // Playwright disables BFCache by default for test determinism. This
        // verifier explicitly exercises persisted pagehide/pageshow, so remove
        // only that default launch argument and diagnose any real exclusion.
        // Playwright also opts macOS into software WebGL fallback by default.
        ignoreDefaultArgs: ['--disable-back-forward-cache', '--enable-unsafe-swiftshader'],
        viewport: verificationViewport,
        trustArgs: fixture!.chromeTrustArgs,
        extension: dist,
        hosts: [launcher.PEAKBAGGER_HOST_RULE],
    });
    console.log(`Verification browser: ${assertVerificationBrowser({
        name: context.browser()!.browserType().name(), version: context.browser()!.version(),
        expectedName: 'chromium', expectedVersion: process.env.BPB_EXPECT_CHROME_VERSION,
    })}`);
    requestEvidence = watchFixtureRequests(context, `https://www.peakbagger.com:${port}`);
    const terrainProviderHosts = new Set([
        'tiles.mapterhorn.com',
        'tiles.maptoolkit.org',
        'caltopo.s3.amazonaws.com',
        'ctusfs.s3.amazonaws.com',
        'tileserver.trimbleoutdoors.com',
        'a.tile.opentopomap.org',
        'tile.openstreetmap.org',
        'services.arcgisonline.com',
    ]);
    const terrainProviderRequests: string[] = [];
    context.on('request', request => {
        try {
            const url = new URL(request.url());
            if (terrainProviderHosts.has(url.hostname)) terrainProviderRequests.push(url.href);
        } catch { /* Ignore non-URL browser requests. */ }
    });

    // --- The MV3 service worker actually boots -------------------------------
    // MV3 workers are lazy. Read Chrome's own command-line extension registry to
    // address the real options page, then send a coordinator message that wakes
    // the worker instead of inferring failure from an initially quiet target list.
    let [worker] = context.serviceWorkers();
    let extensionId = worker ? new URL(worker.url()).host : null;
    if (!extensionId) {
        const registryPage = await context.newPage();
        await registryPage.goto('chrome://extensions-internals/');
        const extensionRecord = await registryPage.waitForFunction(() => {
            try {
                const records = JSON.parse(document.body.innerText);
                return records.find((record: PageResult) => record.location === 'COMMAND_LINE'
                    && record.name === 'Better Peakbagger') || false;
            } catch {
                return false;
            }
        }, null, { timeout: 15000 }).then((handle: JSHandle) => handle.jsonValue());
        const registeredPath = await realpath(extensionRecord.path);
        const expectedPath = await realpath(dist);
        check(registeredPath === expectedPath
            && (!extensionRecord.registry_status || extensionRecord.registry_status === 'ENABLED')
            && extensionRecord.disable_reasons?.length === 0
            && extensionRecord.manifest_version === 3,
        `Chrome did not register the unpacked MV3 extension as enabled: ${JSON.stringify(extensionRecord)}`);
        extensionId = extensionRecord.id;
        await registryPage.close();
    }
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
    if (extensionId && optionsPage) {
        // A live worker answers; a bailed-out one has no listener at all.
        const reply: PageResult = await optionsPage.evaluate(async () =>
            chrome.runtime.sendMessage({ type: 'CAPTURE_STATUS', tabId: -1 })
                .then(value => ({ ok: true, value: value ?? null, extensionId: chrome.runtime.id }))
                .catch(error => ({ ok: false, error: String(error) })));
        check(reply.ok && reply.extensionId === extensionId,
            `the worker never answered CAPTURE_STATUS from its opened extension page: ${reply.error || JSON.stringify(reply)}`);
        worker = context.serviceWorkers()[0]
            || await context.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => null);
        check(!!worker, 'the extension service worker never started after a coordinator message');

        const storageProbe = await optionsPage.evaluate(async () => {
            const keys = {
                sync: 'bpbBrowserVerifySync',
                local: 'bpbBrowserVerifyLocal',
                session: 'bpbBrowserVerifySession'
            };
            const changed = new Promise(resolve => {
                const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
                    if (area === 'local' && changes[keys.local]?.newValue === 'local') {
                        chrome.storage.onChanged.removeListener(listener);
                        resolve(true);
                    }
                };
                chrome.storage.onChanged.addListener(listener);
            });
            await Promise.all([
                chrome.storage.sync.set({ [keys.sync]: 'sync' }),
                chrome.storage.local.set({ [keys.local]: 'local' }),
                chrome.storage.session.set({ [keys.session]: 'session' })
            ]);
            const [sync, local, session, onChanged] = await Promise.all([
                chrome.storage.sync.get<StoredRecords>(keys.sync),
                chrome.storage.local.get<StoredRecords>(keys.local),
                chrome.storage.session.get<StoredRecords>(keys.session),
                changed
            ]);
            await Promise.all([
                chrome.storage.sync.remove(keys.sync),
                chrome.storage.local.remove(keys.local),
                chrome.storage.session.remove(keys.session)
            ]);
            return {
                origin: location.origin,
                version: chrome.runtime.getManifest().version,
                optionsOpenInTab: chrome.runtime.getManifest().options_ui?.open_in_tab,
                renderedVersion: (document.getElementById('about-version') as PageElement | null)?.textContent,
                values: [sync[keys.sync], local[keys.local], session[keys.session]],
                onChanged
            };
        });
        check(storageProbe.origin.startsWith('chrome-extension://')
            && storageProbe.renderedVersion === `Version ${storageProbe.version}`
            && storageProbe.optionsOpenInTab === true,
        `the Chrome options origin or manifest version was wrong: ${JSON.stringify(storageProbe)}`);
        check(storageProbe.onChanged && storageProbe.values.join(',') === 'sync,local,session',
            `Chrome storage areas or storage.onChanged did not round-trip: ${JSON.stringify(storageProbe)}`);
        const peakMapPage = await context.newPage();
        const markerFixturePage = 'https://www.peakbagger.com/Default.aspx?bpb-marker-fixture=1';
        const markerFeed = 'https://www.peakbagger.com/Async/PLLBB.aspx?miny=46.8&maxy=46.9&minx=-121.9&maxx=-121.7&t=A';
        const markerBody = '<ts><t i="-900000001" n="Fixture Summit" a="46.87" o="-121.74" r="10" /></ts>';
        const markerContexts: string[] = [];
        let challengeExtension = false, markerSite: Page | undefined;
        try {
            await context.route(markerFixturePage, route => route.fulfill({ status: 200, contentType: 'text/html',
                body: '<!doctype html><title>Peakbagger marker fixture</title>' }));
            await context.route(markerFeed, route => {
                let frame = '';
                try { frame = route.request().frame().url(); } catch { /* The worker request has no frame. */ }
                markerContexts.push(frame);
                return challengeExtension && frame !== markerFixturePage
                    ? route.fulfill({ status: 403, contentType: 'text/html', headers: { 'cf-mitigated': 'challenge' }, body: '<title>Just a moment</title>' })
                    : route.fulfill({ status: 200, contentType: 'text/xml', body: markerBody });
            });
            await peakMapPage.goto(`chrome-extension://${extensionId}/map/peak-map.html`);
            await peakMapPage.getByRole('button', { name: 'Load map', exact: true }).waitFor();
            await peakMapPage.getByRole('button', { name: 'Search places or coordinates' }).click();
            const placeField = peakMapPage.getByRole('combobox', { name: 'Search places or coordinates' });
            await placeField.fill('Emmons Glacier');
            await peakMapPage.getByRole('option', { name: /^Emmons Glacier Glacier/ }).waitFor();
            await placeField.fill('Tahoma');
            await peakMapPage.getByRole('option', { name: /^Mount Rainier Mountain/ }).waitFor();
            check(await peakMapPage.getByRole('button', { name: 'Search online' }).count() === 0 && markerContexts.length === 0,
                'Cold summit search on the packaged extension should be offline.');
            await placeField.and(peakMapPage.locator('[aria-busy="false"]')).waitFor();
            await placeField.press('Enter');
            await peakMapPage.getByRole('heading', { name: 'Mount Rainier', exact: true }).waitFor();
            const mapSettings = await peakMapPage.evaluate(async () => {
                const allowed = await chrome.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: { enable3dMap: false } });
                const denied = await chrome.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: { theme: 'dark' } });
                return { allowed: allowed?.ok === true, denied: denied?.error?.code === 'forbidden' };
            });
            check(mapSettings.allowed && mapSettings.denied, `The standalone map's settings scope was wrong: ${JSON.stringify(mapSettings)}`);
            const readMarkers = () => waitForCondition<LivePeakReply>(async () => peakMapPage.evaluate(type => chrome.runtime.sendMessage({
                type, id: crypto.randomUUID(), view: { zoom: 11, bounds: { west: -121.9, south: 46.8, east: -121.7, north: 46.9 } },
            }), LIVE_PEAKS_REQUEST), { description: 'settled live marker reply', isReady: reply => !!reply && reply.kind !== 'busy' });
            const directMarkers = await readMarkers();
            check(directMarkers.kind === 'ready' && !directMarkers.viaTab && directMarkers.documents[0] === markerBody
                && markerContexts.length === 1 && markerContexts[0] !== markerFixturePage,
            'The real standalone map should obtain a bounded marker response directly.');
            challengeExtension = true;
            const verifyMarkers = await readMarkers();
            check(verifyMarkers.kind === 'verify' && markerContexts.length === 2,
                'A direct challenge with no Peakbagger tab should wait for the user.');
            markerSite = await context.newPage();
            await markerSite.goto(markerFixturePage);
            await peakMapPage.bringToFront();
            const tabMarkers = await readMarkers();
            check(tabMarkers.kind === 'ready' && tabMarkers.viaTab && tabMarkers.documents[0] === markerBody
                && markerContexts.length === 4 && markerContexts[3] === markerFixturePage,
            'The real worker should recover a challenged marker request in the already-open Peakbagger tab.');
        } finally {
            await markerSite?.close();
            await peakMapPage.close();
            await context.unroute(markerFeed);
            await context.unroute(markerFixturePage);
        }
        await waitForCondition(async () => (await optionsPage.evaluate(readDisconnectedGithubControls)).ready, {
            description: 'opt-in GitHub climber sync disabled before setup',
        });
        const imgbbSaved = await optionsPage.evaluate(async () => {
            const response = await chrome.runtime.sendMessage({
                type: 'PHOTO_IMGBB_SAVE_KEY',
                key: 'browser-verification-only',
            });
            dispatchEvent(new Event('focus'));
            return response;
        });
        check(imgbbSaved?.ok, `Chrome Settings could not save the ImgBB verifier key: ${
            JSON.stringify(imgbbSaved)}`);
        const imgbbOptionsState = await optionsPage.waitForFunction(() => {
            const status = (document.getElementById('imgbb-key-status') as PageElement | null)?.textContent || '';
            if (!status.startsWith('Key saved.')) return false;
            return {
                status,
                removeVisible: !(document.getElementById('imgbb-key-remove') as PageElement | null)?.hidden,
            };
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(imgbbOptionsState?.removeVisible
            && /Uploads need access to api\.imgbb\.com/.test(imgbbOptionsState?.status || ''),
        `Chrome Settings did not own the saved ImgBB connection: ${JSON.stringify(imgbbOptionsState)}`);
        if (process.env.BPB_VERIFY_IMGBB_OPTIONS_SCREENSHOT) {
            await optionsPage.locator('#capture-photos .card').screenshot({
                path: process.env.BPB_VERIFY_IMGBB_OPTIONS_SCREENSHOT,
            });
        }

        const exportCredentials = optionsPage.locator('#settings-backup-export-credentials');
        check(!await exportCredentials.isChecked(),
            'Chrome Settings manual export unexpectedly included credentials by default');
        await exportCredentials.check();
        const [settingsDownload] = await Promise.all([
            optionsPage.waitForEvent('download'),
            optionsPage.locator('#settings-backup-export').click(),
        ]);
        const exportedSettingsContent = await readDownloadText(settingsDownload);
        let exportedSettings = null;
        try { exportedSettings = JSON.parse(exportedSettingsContent); } catch { /* checked below */ }
        check(exportedSettings?.apiKeys?.imgbb === 'browser-verification-only'
            && exportedSettings?.settings
            && !await exportCredentials.isChecked()
            && Object.keys(exportedSettings.settings).length >= 20,
        `Chrome manual settings export was incomplete: ${JSON.stringify({
            hasPayload: !!exportedSettings,
            apiKey: exportedSettings?.apiKeys?.imgbb,
            settingCount: Object.keys(exportedSettings?.settings || {}).length,
        })}`);

        const importedSettings = structuredClone(exportedSettings);
        if (importedSettings) {
            importedSettings.settings.units = 'imperial';
            importedSettings.apiKeys.imgbb = 'browser-verification-imported';
            await optionsPage.locator('#settings-backup-file').setInputFiles({
                name: 'browser-verification-settings.json',
                mimeType: 'application/json',
                buffer: Buffer.from(`${JSON.stringify(importedSettings)}\n`),
            });
        }
        const settingsImportCopy = await optionsPage.waitForFunction(() => {
            const confirmation = (document.getElementById('settings-backup-confirmation') as PageElement | null);
            const copy = (document.getElementById('settings-backup-confirmation-detail') as PageElement | null)?.textContent || '';
            return !confirmation?.hidden && /settings and saved API keys/i.test(copy) ? copy : false;
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(async () =>
            optionsPage.locator('#settings-backup-confirmation-detail').textContent().catch(() => ''));
        check(/settings and saved API keys/i.test(settingsImportCopy || ''),
            `Chrome settings import did not disclose API-key replacement: ${JSON.stringify(settingsImportCopy)}`);
        if (process.env.BPB_VERIFY_SETTINGS_TRANSFER_SCREENSHOT) {
            await optionsPage.locator('#github-settings-backup .card').screenshot({
                path: process.env.BPB_VERIFY_SETTINGS_TRANSFER_SCREENSHOT,
            });
        }
        if (process.env.BPB_VERIFY_SETTINGS_TRANSFER_NARROW_SCREENSHOT) {
            const previousViewport = optionsPage.viewportSize();
            await optionsPage.setViewportSize({ width: 480, height: 760 });
            await optionsPage.locator('#github-settings-backup .card').screenshot({
                path: process.env.BPB_VERIFY_SETTINGS_TRANSFER_NARROW_SCREENSHOT,
            });
            if (previousViewport) await optionsPage.setViewportSize(previousViewport!);
        }
        await optionsPage.locator('#settings-backup-confirm').click();
        const importedSettingsState = await waitForPageCondition(optionsPage, async () => {
            const [{ bpbSettings }, { bpbImgbbAuth }] = await Promise.all([
                chrome.storage.sync.get<StoredRecords>('bpbSettings'),
                chrome.storage.local.get<StoredRecords>('bpbImgbbAuth'),
            ]);
            return bpbSettings?.units === 'imperial'
                && bpbImgbbAuth?.key === 'browser-verification-imported';
        }, null, { timeout: 5000 }).then(() => true).catch(() => false);
        check(importedSettingsState,
            'Chrome manual settings import did not replace both settings and the API key');
        const restoredSettingsState = await optionsPage.evaluate(async content => {
            const response = await chrome.runtime.sendMessage({
                type: 'SETTINGS_FILE_IMPORT',
                content,
            });
            const [{ bpbSettings }, { bpbImgbbAuth }] = await Promise.all([
                chrome.storage.sync.get<StoredRecords>('bpbSettings'),
                chrome.storage.local.get<StoredRecords>('bpbImgbbAuth'),
            ]);
            return {
                response,
                units: bpbSettings?.units,
                apiKey: bpbImgbbAuth?.key,
            };
        }, exportedSettingsContent);
        check(restoredSettingsState.response?.ok
            && restoredSettingsState.units === exportedSettings?.settings?.units
            && restoredSettingsState.apiKey === 'browser-verification-only',
        `Chrome settings verifier cleanup did not restore its values: ${
            JSON.stringify(restoredSettingsState)}`);

        await optionsPage.locator('#units').selectOption('metric');
        const optionPersisted = await waitForPageCondition(optionsPage, async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.units === 'metric',
        null, { timeout: 5000 }).then(() => true).catch(() => false);
        check(optionPersisted, 'the Chrome options page did not persist a real setting change');
        await optionsPage.locator('#unit-customize summary').click();
        await optionsPage.locator('#distance-units').selectOption('imperial');
        await waitForPageCondition(optionsPage, async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.distanceUnits === 'imperial'
            && document.getElementById('unit-example-gpx')?.textContent === '12.4 mi · 800 m ascent',
        null, { timeout: 5000 });
        await optionsPage.locator('#unit-reset').click();
        await waitForPageCondition(optionsPage, async () => {
            const stored = (await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined;
            return stored?.distanceUnits === 'default' && (document.getElementById('unit-reset') as HTMLButtonElement | null)?.disabled === true;
        }, null, { timeout: 5000 });
        await optionsPage.locator('#unit-customize summary').click();
        await optionsPage.locator('#units').selectOption('auto');
        await waitForPageCondition(optionsPage, async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.units === 'auto',
        null, { timeout: 5000 });
        await optionsPage.evaluate(async () => {
            // Use the worker's settings queue. A raw read/replace here can
            // race the real options write and silently disable the later
            // owner-only backup fixture when that stale write completes.
            const response = await chrome.runtime.sendMessage({
                type: 'SETTINGS_PATCH', patch: { enableGithubBackup: true },
            });
            if (!response?.ok || response.settings?.enableGithubBackup !== true) {
                throw new Error('Chrome backup fixture settings were not acknowledged');
            }
            await chrome.storage.local.set({
                bpbGithubAuth: {
                    token: 'browser-verification-only',
                    repo: { owner: 'fixture', name: 'backup', branch: 'main', fullName: 'fixture/backup' }
                }
            });
        });

        // --- Extension-owned photo editor and local library -----------------
        const photoPage = await context.newPage();
        const photoErrors: string[] = [];
        photoPage.on('pageerror', error => photoErrors.push(String(error)));
        // Record the worst duplication the grid ever showed rather than a single
        // late sample: overlapping renders can settle, so sampling once cannot
        // prove a photo was never listed twice.
        await photoPage.addInitScript(() => {
            globalThis.__bpbMaxCardsPerPhoto = 0;
            addEventListener('DOMContentLoaded', () => {
                const list = (document.getElementById('library-list') as PageElement | null);
                if (!list) return;
                const sample = () => {
                    const counts = new Map();
                    for (const heading of list.querySelectorAll<PageElement>('.photo-card h3')) {
                        counts.set(heading.textContent, (counts.get(heading.textContent) || 0) + 1);
                    }
                    for (const count of counts.values()) {
                        globalThis.__bpbMaxCardsPerPhoto =
                            Math.max(globalThis.__bpbMaxCardsPerPhoto, count);
                    }
                };
                new MutationObserver(sample).observe(list, { childList: true });
            });
        });
        await photoPage.goto(`chrome-extension://${extensionId}/photos/photos.html?mode=library`);
        await photoPage.locator('#library-view').waitFor({ state: 'visible', timeout: 5000 });
        const photoLibraryState = await photoPage.waitForFunction(() => {
            const status = (document.getElementById('photo-backup-status') as PageElement | null)?.textContent || '';
            if (/Checking/.test(status)) return false;
            return {
                heading: (document.getElementById('library-heading') as PageElement | null)?.textContent,
                backup: document.querySelector<PageElement>('.backup-card')?.textContent,
                status,
                // No key form sits in the page; key setup is a modal opened only by Upload.
                credentialHidden: !document.getElementById('credential-card')
                    && !(document.getElementById('imgbb-dialog') as HTMLDialogElement | null)?.open,
                horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            };
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(photoLibraryState?.heading === 'Photo library'
            && /photo-library\.json/.test(photoLibraryState?.backup || '')
            && /Original images, API keys, and remote deletion links stay on this device/.test(
                photoLibraryState?.backup || ''
            )
            && /fixture\/backup/.test(photoLibraryState?.status || '')
            && photoLibraryState?.credentialHidden === true
            && !photoLibraryState?.horizontalOverflow,
        `the packaged photo library or recovery boundary was wrong: ${JSON.stringify({
            photoLibraryState,
            photoErrors,
        })}`);

        await photoPage.locator('#show-editor').click();
        const photoTitle = photoShowcaseSource
            ? 'Alpine ridge topo'
            : 'browser-verification-topo';
        if (photoShowcaseSource) {
            await photoPage.locator('#photo-file').setInputFiles(photoShowcaseSource);
        } else {
            await photoPage.evaluate(async () => {
                const canvas = document.createElement('canvas');
                canvas.width = 900;
                canvas.height = 600;
                const drawing = canvas.getContext('2d');
                const sky = drawing!.createLinearGradient(0, 0, 0, 600);
                sky.addColorStop(0, '#8fc7e8');
                sky.addColorStop(1, '#f2dfba');
                drawing!.fillStyle = sky;
                drawing!.fillRect(0, 0, 900, 600);
                drawing!.fillStyle = '#566b60';
                drawing!.beginPath();
                drawing!.moveTo(0, 600);
                drawing!.lineTo(260, 230);
                drawing!.lineTo(430, 410);
                drawing!.lineTo(640, 150);
                drawing!.lineTo(900, 600);
                drawing!.closePath();
                drawing!.fill();
                const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
                const transfer = new DataTransfer();
                transfer.items.add(new File([blob as Blob], 'browser-verification-topo.png', { type: 'image/png' }));
                const input: PageResult = (document.getElementById('photo-file') as PageElement | null);
                Object.defineProperty(input, 'files', { configurable: true, value: transfer.files });
                input!.dispatchEvent(new Event('change', { bubbles: true }));
            });
        }
        await photoPage.locator('#editor-workspace:not(.is-empty)').waitFor({ state: 'visible', timeout: 5000 });
        await photoPage.locator('#photo-title').fill(photoTitle);
        await photoPage.locator('#photo-caption').fill(photoShowcaseSource
            ? 'An example climbing route marked over an alpine ridge'
            : 'Browser verification mountain route');
        await photoPage.locator('[data-tool="route"]').click();
        if (photoShowcaseSource) {
            await photoPage.locator('#route-arrow').check();
            await photoPage.locator('#route-smooth').check();
        }
        const overlayBounds = await photoPage.locator('#photo-overlay').boundingBox();
        if (overlayBounds) {
            const routePoints = photoShowcaseSource
                ? [[0.31, 0.78], [0.39, 0.65], [0.46, 0.56], [0.52, 0.43], [0.57, 0.31], [0.62, 0.2]]
                : [[0.32, 0.72], [0.58, 0.38]];
            for (const [x, y] of routePoints) {
                await photoPage.mouse.click(overlayBounds.x + overlayBounds.width * x,
                    overlayBounds.y + overlayBounds.height * y);
            }
            await photoPage.locator('#finish-route').click();
        }
        const photoEditorState = await photoPage.waitForFunction(() => {
            const saved = (document.getElementById('save-status') as PageElement | null)?.textContent || '';
            const route = document.querySelector<PageElement>('#photo-overlay path');
            if (!/Saved on this device/.test(saved) || !route) return false;
            const viewport = (document.getElementById('photo-viewport') as PageElement | null)?.getBoundingClientRect();
            return {
                saved,
                route: route.getAttribute('d'),
                upload: (document.getElementById('upload-insert') as PageElement | null)?.textContent?.trim(),
                viewport: viewport ? { width: viewport.width, height: viewport.height } : null,
            };
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(photoEditorState?.route
            && photoEditorState.upload === 'Upload to ImgBB'
            && photoEditorState.viewport?.width > 300
            && photoEditorState.viewport?.height > 300,
        `the packaged topo editor did not decode, annotate, and autosave: ${JSON.stringify({
            photoEditorState,
            photoErrors,
        })}`);

        // Use only native button activation and key presses for the equivalent
        // annotation editor. The SVG stays one visual rendering while the list
        // and route-point buttons carry the semantic selection and focus.
        await photoPage.locator('[data-tool="bolt"]').focus();
        await photoPage.keyboard.press('Enter');
        await photoPage.locator('#add-at-center').focus();
        await photoPage.keyboard.press('Enter');
        await photoPage.waitForFunction(() =>
            document.querySelectorAll<PageElement>('#annotation-list [data-object-id]').length === 2);
        const boltControl = photoPage.locator('#annotation-list [data-object-id]', {
            hasText: /^Bolt$/,
        });
        await boltControl.focus();
        await photoPage.keyboard.press('Enter');
        await photoPage.keyboard.press('ArrowRight');
        await photoPage.keyboard.up('ArrowRight');
        await photoPage.locator('#duplicate-object').focus();
        await photoPage.keyboard.press('Enter');
        const selectedCopy = photoPage.locator('#annotation-list [aria-pressed="true"]');
        await selectedCopy.focus();
        await photoPage.keyboard.press('Delete');
        await photoPage.keyboard.press('Control+z');

        const routeControl = photoPage.locator('#annotation-list [data-object-id]', {
            hasText: /^Route, /,
        });
        await routeControl.focus();
        await photoPage.keyboard.press('Enter');
        const secondRoutePoint = photoPage.locator('#route-point-list [data-vertex="1"]');
        await secondRoutePoint.focus();
        await photoPage.keyboard.press('Enter');
        const selectedRoutePath = photoPage.locator(
            '#photo-overlay [data-bpb-object].selected > path:not([data-bpb-hit-target])'
        );
        const routeBeforeKeyboardNudge = await selectedRoutePath.getAttribute('d');
        await photoPage.keyboard.press('ArrowDown');
        await photoPage.keyboard.up('ArrowDown');
        const routeAfterKeyboardNudge = await selectedRoutePath.getAttribute('d');
        await photoPage.keyboard.press('Control+z');
        const semanticEditorState = await photoPage.evaluate(() => ({
            annotations: [...document.querySelectorAll<PageElement>('#annotation-list [data-object-id]')]
                .map(button => button.textContent),
            overlayHidden: (document.getElementById('photo-overlay') as PageElement | null)?.getAttribute('aria-hidden'),
            focusedVertex: (document.activeElement as HTMLElement | null)?.dataset?.vertex ?? null,
            selectedVertex: document.activeElement?.getAttribute?.('aria-pressed') ?? null,
            restoredRoute: document.querySelector(
                '#photo-overlay [data-bpb-object].selected > path:not([data-bpb-hit-target])'
            )?.getAttribute('d'),
        }));
        const semanticRoleState = {
            bolt: await photoPage.getByRole('button', { name: /^Bolt, layer / }).count(),
            route: await photoPage.getByRole('button', {
                name: /^Route, 2 points, layer /,
            }).count(),
            point: await photoPage.getByRole('button', { name: /^Point 2:/ }).count(),
        };
        check(semanticEditorState.annotations.length === 3
            && semanticEditorState.annotations.some(label => label === 'Bolt')
            && semanticEditorState.annotations.some(label => /^Route, 2 points$/.test(label))
            && semanticEditorState.overlayHidden === 'true'
            && semanticEditorState.focusedVertex === '1'
            && semanticEditorState.selectedVertex === 'true'
            && semanticRoleState.bolt >= 1
            && semanticRoleState.route === 1
            && semanticRoleState.point === 1
            && routeAfterKeyboardNudge !== routeBeforeKeyboardNudge
            && semanticEditorState.restoredRoute === routeBeforeKeyboardNudge,
        `the packaged topo keyboard editor lost semantics, focus, or history: ${JSON.stringify({
            semanticEditorState,
            semanticRoleState,
            routeBeforeKeyboardNudge,
            routeAfterKeyboardNudge,
            photoErrors,
        })}`);
        await routeControl.focus();
        await photoPage.keyboard.press('Enter');

        // Coalescing a slider drag into one Undo depends on Chrome's own range
        // input: many `input` events while the thumb moves, exactly one `change`
        // when it is released. jsdom cannot establish either, so the drag here is
        // a real pointer moving a real thumb.
        const routeWidthControl = photoPage.locator('#route-width');
        await routeWidthControl.scrollIntoViewIfNeeded();
        const widthBox = await routeWidthControl.boundingBox();
        const widthBefore = await routeWidthControl.inputValue();
        await photoPage.evaluate(() => {
            const slider = (document.getElementById('route-width') as PageElement | null);
            globalThis.__bpbSliderEvents = { input: 0, change: 0 };
            slider!.addEventListener('input', () => { globalThis.__bpbSliderEvents.input += 1; });
            slider!.addEventListener('change', () => { globalThis.__bpbSliderEvents.change += 1; });
        });
        if (widthBox) {
            const thumbFraction = (Number(widthBefore) - 1) / 99;
            await photoPage.mouse.move(widthBox.x + widthBox.width * thumbFraction,
                widthBox.y + widthBox.height / 2);
            await photoPage.mouse.down();
            for (let step = 1; step <= 20; step += 1) {
                await photoPage.mouse.move(
                    widthBox.x + widthBox.width * (thumbFraction + (1 - thumbFraction) * step / 20),
                    widthBox.y + widthBox.height / 2);
            }
            await photoPage.mouse.up();
        }
        const sliderUndoState = await photoPage.evaluate(async widthAtStart => {
            const events = { ...globalThis.__bpbSliderEvents };
            const dragged = (document.getElementById('route-width') as PageElement | null)!.value;
            (document.getElementById('undo') as PageElement | null)!.click();
            await new Promise(resolve => setTimeout(resolve, 0));
            return {
                events,
                dragged,
                afterOneUndo: (document.getElementById('route-width') as PageElement | null)!.value,
                widthAtStart,
                routeSurvived: !!document.querySelector<PageElement>('#photo-overlay path'),
            };
        }, widthBefore);
        check(sliderUndoState.events.input >= 5
            && sliderUndoState.events.change === 1
            && sliderUndoState.dragged !== sliderUndoState.widthAtStart
            && sliderUndoState.afterOneUndo === sliderUndoState.widthAtStart
            && sliderUndoState.routeSurvived,
        `one real drag of Route width was not one Undo: ${JSON.stringify({
            sliderUndoState,
            photoErrors,
        })}`);
        const originalUploadState = await photoPage.waitForFunction(() => {
            const estimate = (document.getElementById('upload-estimate') as PageElement | null)?.textContent || '';
            if (!/^[\d.]+ (?:B|KB|MB) (?:PNG|JPEG)$/.test(estimate)) return false;
            const format = (document.getElementById('upload-format') as PageElement | null);
            return {
                format: format?.value,
                labels: [...((format as unknown as HTMLSelectElement | null)?.options || [])].map(option => option.textContent),
                qualityHidden: (document.getElementById('jpeg-quality-control') as PageElement | null)?.hidden,
                estimate,
                note: (document.getElementById('upload-estimate-note') as PageElement | null)?.textContent,
                sourceWidth: (document.getElementById('source-image') as PageElement | null)?.naturalWidth,
                sourceHeight: (document.getElementById('source-image') as PageElement | null)?.naturalHeight,
            };
        }, null, { timeout: 10_000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(originalUploadState?.format === 'original'
            && originalUploadState.labels.join('|')
                === 'Original format · PNG|PNG · lossless|JPEG · smaller file'
            && originalUploadState.qualityHidden === true
            && /PNG$/.test(originalUploadState.estimate || '')
            && originalUploadState.note === `${originalUploadState.sourceWidth} × ${
                originalUploadState.sourceHeight} · full resolution · no metadata`,
        `the original-format PNG estimate was wrong: ${JSON.stringify({
            originalUploadState,
            photoErrors,
        })}`);

        await photoPage.locator('#upload-format').selectOption('jpeg');
        await photoPage.locator('#jpeg-quality').evaluate(input => {
            (input as HTMLInputElement).value = '70';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const jpegUploadState = await photoPage.waitForFunction(() => {
            const estimate = (document.getElementById('upload-estimate') as PageElement | null)?.textContent || '';
            const saved = (document.getElementById('save-status') as PageElement | null)?.textContent || '';
            if (!/^[\d.]+ (?:B|KB|MB) (?:PNG|JPEG)$/.test(estimate) || !/Saved on this device/.test(saved)) return false;
            const footer = document.querySelector<PageElement>('.topo-details')?.getBoundingClientRect();
            return {
                format: (document.getElementById('upload-format') as PageElement | null)?.value,
                qualityHidden: (document.getElementById('jpeg-quality-control') as PageElement | null)?.hidden,
                quality: (document.getElementById('jpeg-quality') as PageElement | null)?.value,
                qualityLabel: (document.getElementById('jpeg-quality-value') as PageElement | null)?.textContent,
                estimate,
                note: (document.getElementById('upload-estimate-note') as PageElement | null)?.textContent,
                sourceWidth: (document.getElementById('source-image') as PageElement | null)?.naturalWidth,
                sourceHeight: (document.getElementById('source-image') as PageElement | null)?.naturalHeight,
                footerHeight: footer?.height,
            };
        }, null, { timeout: 10_000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(jpegUploadState?.format === 'jpeg'
            && jpegUploadState.qualityHidden === false
            && jpegUploadState.quality === '70'
            && jpegUploadState.qualityLabel === '70%'
            && /JPEG$/.test(jpegUploadState.estimate || '')
            && jpegUploadState.note === `${jpegUploadState.sourceWidth} × ${
                jpegUploadState.sourceHeight} · full resolution · no metadata`
            && jpegUploadState.footerHeight < 260,
        `the JPEG quality or encoded estimate was wrong: ${JSON.stringify({
            jpegUploadState,
            photoErrors,
        })}`);
        if (photoShowcaseSource && overlayBounds) {
            const place = async (tool: string, x: number, y: number) => {
                await photoPage.locator(`[data-tool="${tool}"]`).click();
                await photoPage.mouse.click(overlayBounds.x + overlayBounds.width * x,
                    overlayBounds.y + overlayBounds.height * y);
            };
            await photoPage.locator('[data-tool="bolt"]').click();
            await photoPage.locator('#object-color').selectOption('#ffffff');
            await photoPage.mouse.click(overlayBounds.x + overlayBounds.width * 0.46,
                overlayBounds.y + overlayBounds.height * 0.56);
            await photoPage.mouse.click(overlayBounds.x + overlayBounds.width * 0.57,
                overlayBounds.y + overlayBounds.height * 0.31);
            await place('anchor', 0.62, 0.2);
            await place('pitch', 0.52, 0.43);
            await place('text', 0.67, 0.31);
            await photoPage.locator('#object-text').fill('Example route');
            await photoPage.locator('[data-tool="select"]').click();
            await photoPage.mouse.click(overlayBounds.x + overlayBounds.width * 0.39,
                overlayBounds.y + overlayBounds.height * 0.65);
            await photoPage.waitForFunction(() => {
                const saved = (document.getElementById('save-status') as PageElement | null)?.textContent || '';
                const estimate = (document.getElementById('upload-estimate') as PageElement | null)?.textContent || '';
                return /Saved on this device/.test(saved)
                    && /^[\d.]+ (?:B|KB|MB) (?:PNG|JPEG)$/.test(estimate)
                    && document.querySelectorAll<PageElement>('#photo-overlay [data-bpb-object]').length >= 6;
            }, null, { timeout: 10_000 });
        }
        if (process.env.BPB_VERIFY_PHOTO_SCREENSHOT) {
            await photoPage.evaluate(() => scrollTo(0, 0));
            await photoPage.screenshot({
                path: process.env.BPB_VERIFY_PHOTO_SCREENSHOT,
                fullPage: true,
            });
        }
        const originalPhotoViewport = photoPage.viewportSize();
        await photoPage.setViewportSize({ width: 520, height: 800 });
        const narrowPhotoState = await photoPage.evaluate(() => ({
            horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            sidebarWidth: document.querySelector<PageElement>('.editor-sidebar')?.getBoundingClientRect().width,
            annotationWidth: document.querySelector<PageElement>('.annotation-browser')?.getBoundingClientRect().width,
            bodyWidth: document.body.getBoundingClientRect().width,
            footerHeight: document.querySelector<PageElement>('.topo-details')?.getBoundingClientRect().height,
            formatWidth: (document.getElementById('upload-format') as PageElement | null)?.getBoundingClientRect().width,
        }));
        check(!narrowPhotoState.horizontalOverflow
            && narrowPhotoState.sidebarWidth! <= narrowPhotoState.bodyWidth
            && narrowPhotoState.annotationWidth! <= narrowPhotoState.bodyWidth
            && narrowPhotoState.footerHeight! < 420
            && narrowPhotoState.formatWidth! <= narrowPhotoState.bodyWidth,
        `the narrow photo editor overflowed horizontally: ${JSON.stringify(narrowPhotoState)}`);
        if (process.env.BPB_VERIFY_PHOTO_NARROW_SCREENSHOT) {
            await photoPage.evaluate(() => scrollTo(0, 0));
            await photoPage.screenshot({
                path: process.env.BPB_VERIFY_PHOTO_NARROW_SCREENSHOT,
                fullPage: true,
            });
        }
        if (originalPhotoViewport) await photoPage.setViewportSize(originalPhotoViewport!);

        // Reopen on the library with that autosaved photo in IndexedDB. This is
        // the "Choose from library…" entry point, and it is the one boot where
        // setView() and initialize() both start a render.
        await photoPage.goto(`chrome-extension://${extensionId}/photos/photos.html?mode=library`);
        const listedPhotoState = await photoPage.waitForFunction(() => {
            const cards = document.querySelectorAll<PageElement>('#library-list .photo-card');
            const storage = (document.getElementById('storage-summary') as PageElement | null)?.textContent || '';
            // storage-summary is written at the end of a render pass, so this
            // waits for a finished list rather than a partly drawn one.
            if (!cards.length || !storage) return false;
            return {
                cards: cards.length,
                titles: [...cards].map(card => card.querySelector<PageElement>('h3')?.textContent),
                maxCardsPerPhoto: globalThis.__bpbMaxCardsPerPhoto,
                emptyHidden: (document.getElementById('library-empty') as PageElement | null)?.hidden,
            };
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(listedPhotoState?.cards === 1
            && listedPhotoState.maxCardsPerPhoto === 1
            && listedPhotoState.titles[0] === photoTitle
            && listedPhotoState.emptyHidden === true,
        `the saved photo was not listed exactly once: ${JSON.stringify({
            listedPhotoState,
            photoErrors,
        })}`);

        // Seed enough clean catalog rows to cross the page boundary without
        // repeating the expensive image-decode/editor path 48 times. This is
        // still the real extension origin, IndexedDB implementation, page
        // bundle, and CSS; the scale suite separately pins catalog timing and
        // transaction counts in a deterministic harness.
        await photoPage.evaluate(async () => {
            const database: PageResult = await new Promise((resolve, reject) => {
                const request = indexedDB.open('betterPeakbaggerPhotos');
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            const [photo, thumbnail]: PageResult = await new Promise((resolve, reject) => {
                const transaction = database.transaction(['photos', 'thumbnails']);
                const photoRequest = transaction.objectStore('photos').getAll();
                const thumbnailRequest = transaction.objectStore('thumbnails').getAll();
                transaction.oncomplete = () =>
                    resolve([photoRequest.result[0], thumbnailRequest.result[0]]);
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error);
            });
            await new Promise((resolve, reject) => {
                const transaction = database.transaction(['photos', 'thumbnails'], 'readwrite');
                for (let index = 1; index <= 48; index += 1) {
                    const localId = `browser-library-page-${String(index).padStart(2, '0')}`;
                    const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
                    transaction.objectStore('photos').put({
                        ...structuredClone(photo),
                        localId,
                        title: `Browser library page ${String(index).padStart(2, '0')}`,
                        source: { ...photo.source, sha256: index.toString(16).padStart(64, '0') },
                        createdAt: timestamp,
                        updatedAt: timestamp,
                        assets: {
                            originalRetained: false,
                            projectRetained: false,
                            thumbnailRetained: true,
                        },
                    });
                    transaction.objectStore('thumbnails').put({
                        localId,
                        blob: thumbnail.blob,
                    });
                }
                transaction.oncomplete = resolve;
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error);
            });
            database.close();
        });
        await photoPage.reload();
        const pagedLibraryState = await photoPage.waitForFunction(() => {
            const cards = document.querySelectorAll<PageElement>('#library-list .photo-card');
            const pagination = (document.getElementById('library-pagination') as PageElement | null);
            if (cards.length !== 48 || pagination?.hidden) return false;
            const pageStatus = (document.getElementById('library-page-status') as PageElement | null)?.textContent || '';
            const paginationRect = pagination!.getBoundingClientRect();
            return {
                cards: cards.length,
                pageStatus,
                previousDisabled: (document.getElementById('library-previous') as PageElement | null)?.disabled,
                nextDisabled: (document.getElementById('library-next') as PageElement | null)?.disabled,
                paginationWidth: paginationRect.width,
                viewportWidth: document.documentElement.clientWidth,
                horizontalOverflow:
                    document.documentElement.scrollWidth > document.documentElement.clientWidth,
            };
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(pagedLibraryState?.cards === 48
            && pagedLibraryState.pageStatus === 'Page 1 of 2 · 49 photos'
            && pagedLibraryState.previousDisabled === true
            && pagedLibraryState.nextDisabled === false
            && pagedLibraryState.paginationWidth <= pagedLibraryState.viewportWidth
            && !pagedLibraryState.horizontalOverflow,
        `the packaged photo library did not render its first bounded page: ${JSON.stringify({
            pagedLibraryState,
            photoErrors,
        })}`);
        if (process.env.BPB_VERIFY_PHOTO_LIBRARY_SCREENSHOT) {
            await photoPage.locator('#library-pagination').screenshot({
                path: process.env.BPB_VERIFY_PHOTO_LIBRARY_SCREENSHOT,
            });
        }

        await photoPage.setViewportSize({ width: 520, height: 800 });
        const narrowLibraryState = await photoPage.evaluate(() => {
            const pagination = (document.getElementById('library-pagination') as PageElement | null);
            const bounds = pagination!.getBoundingClientRect();
            return {
                cards: document.querySelectorAll<PageElement>('#library-list .photo-card').length,
                pageStatus: (document.getElementById('library-page-status') as PageElement | null)?.textContent,
                paginationLeft: bounds.left,
                paginationRight: bounds.right,
                viewportWidth: document.documentElement.clientWidth,
                horizontalOverflow:
                    document.documentElement.scrollWidth > document.documentElement.clientWidth,
            };
        });
        check(narrowLibraryState.cards === 48
            && narrowLibraryState.pageStatus === 'Page 1 of 2 · 49 photos'
            && narrowLibraryState.paginationLeft >= 0
            && narrowLibraryState.paginationRight <= narrowLibraryState.viewportWidth
            && !narrowLibraryState.horizontalOverflow,
        `the narrow paged photo library overflowed: ${JSON.stringify(narrowLibraryState)}`);
        if (process.env.BPB_VERIFY_PHOTO_LIBRARY_NARROW_SCREENSHOT) {
            await photoPage.locator('#library-pagination').screenshot({
                path: process.env.BPB_VERIFY_PHOTO_LIBRARY_NARROW_SCREENSHOT,
            });
        }
        await photoPage.locator('#library-next').click();
        const secondPageState = await photoPage.waitForFunction(() => {
            const pageStatus = (document.getElementById('library-page-status') as PageElement | null)?.textContent || '';
            if (pageStatus !== 'Page 2 of 2 · 49 photos') return false;
            return {
                cards: document.querySelectorAll<PageElement>('#library-list .photo-card').length,
                previousDisabled: (document.getElementById('library-previous') as PageElement | null)?.disabled,
                nextDisabled: (document.getElementById('library-next') as PageElement | null)?.disabled,
            };
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(secondPageState?.cards === 1
            && secondPageState.previousDisabled === false
            && secondPageState.nextDisabled === true,
        `the packaged photo library did not navigate to its final page: ${
            JSON.stringify(secondPageState)}`);
        if (originalPhotoViewport) await photoPage.setViewportSize(originalPhotoViewport!);

        // A report return context adds presentation controls to both Library
        // and Editor. The token need not be worker-valid until an insertion is
        // attempted; keeping this fixture read-only lets the packaged page and
        // real sync-storage route prove the contextual UI without uploading.
        await photoPage.setViewportSize({ width: 1600, height: 900 });
        await photoPage.goto(
            `chrome-extension://${extensionId}/photos/photos.html?mode=library`
            + '&returnToken=browser-verification-only'
        );
        await photoPage.locator('#library-view [data-report-width-control]')
            .waitFor({ state: 'visible', timeout: 5000 });
        await photoPage.getByRole('button', { name: 'Edit', exact: true }).first().click();
        await photoPage.locator('#editor-workspace:not(.is-empty)').waitFor({ state: 'visible', timeout: 5000 });
        await photoPage.locator('[data-report-width]').first().selectOption('320');
        await photoPage.locator('#upload-format').selectOption('jpeg');
        await photoPage.locator('#jpeg-quality-control').waitFor({ state: 'visible', timeout: 5000 });
        await waitForPageCondition(photoPage, async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.reportImageWidth === 320,
        null, { timeout: 5000 });
        const reportSizeState = await photoPage.evaluate(() => {
            const rect = (node: Element | null | undefined) => {
                const bounds = node?.getBoundingClientRect();
                return bounds ? {
                    top: bounds.top,
                    right: bounds.right,
                    bottom: bounds.bottom,
                    left: bounds.left,
                    width: bounds.width,
                    height: bounds.height,
                } : null;
            };
            const visible = [...document.querySelectorAll<PageElement>('[data-report-width-control]')]
                .find(control => !control.hidden && control.offsetParent);
            const stage = (document.getElementById('photo-stage') as PageElement | null);
            const stageRect = stage?.getBoundingClientRect();
            const controlRect = visible?.getBoundingClientRect();
            const estimateBox = document.querySelector<PageElement>('.upload-estimate');
            const estimateStrong = (document.getElementById('upload-estimate') as PageElement | null);
            const estimateNote = (document.getElementById('upload-estimate-note') as PageElement | null);
            const estimateColors = () => ({
                strong: getComputedStyle(estimateStrong!).color,
                note: getComputedStyle(estimateNote!).color,
            });
            const estimateWasWarning = estimateBox?.classList.contains('is-warning');
            estimateBox?.classList.remove('is-warning');
            const neutralEstimateColors = estimateColors();
            estimateBox?.classList.add('is-warning');
            const warningEstimateColors = estimateColors();
            estimateBox?.classList.toggle('is-warning', estimateWasWarning);
            return {
                choices: [...document.querySelectorAll<PageElement>('[data-report-width]')]
                    .map(select => ({
                        value: select.value,
                        labels: [...(select as unknown as HTMLSelectElement).options].map(option => option.textContent),
                    })),
                note: visible?.querySelector<PageElement>('.report-width-note')?.textContent,
                stage: stageRect ? {
                    width: stageRect.width,
                    maxWidth: getComputedStyle(stage!).maxWidth,
                } : null,
                control: controlRect ? {
                    left: controlRect.left,
                    right: controlRect.right,
                    width: controlRect.width,
                } : null,
                exportSummary: (document.getElementById('export-summary') as PageElement | null)?.textContent,
                sourceWidth: (document.getElementById('source-image') as PageElement | null)?.naturalWidth,
                sourceHeight: (document.getElementById('source-image') as PageElement | null)?.naturalHeight,
                footer: {
                    box: rect(document.querySelector<PageElement>('.topo-details')),
                    summary: rect(document.querySelector<PageElement>('.editor-summary')),
                    options: rect(document.querySelector<PageElement>('.file-options')),
                    format: rect(document.querySelector<PageElement>('.file-options > :first-child')),
                    quality: rect((document.getElementById('jpeg-quality-control') as PageElement | null)),
                    estimate: rect(document.querySelector<PageElement>('.upload-estimate')),
                    reportSize: rect(visible),
                    clear: rect((document.getElementById('clear-annotations') as PageElement | null)),
                    primary: rect((document.getElementById('upload-insert') as PageElement | null)),
                },
                estimateColors: {
                    neutral: neutralEstimateColors,
                    warning: warningEstimateColors,
                },
                horizontalOverflow:
                    document.documentElement.scrollWidth > document.documentElement.clientWidth,
            };
        });
        type Edge = 'top' | 'right' | 'bottom' | 'left' | 'width' | 'height';
        const aligned = (first: Record<Edge, number> | null, second: Record<Edge, number> | null, edge: Edge, tolerance = 1) =>
            Math.abs((first?.[edge] ?? Number.NaN) - (second?.[edge] ?? Number.NaN)) <= tolerance;
        check(reportSizeState.choices.length === 2
            && reportSizeState.choices.every(choice => choice.value === '320')
            && reportSizeState.choices.every(choice =>
                choice.labels.join('|')
                    === 'Small · 320 px|Medium · 480 px|Large · 640 px|Original')
            && /Upload stays full resolution/.test(reportSizeState.note || '')
            && (reportSizeState.stage?.width as number) <= 320.5
            && reportSizeState.stage?.maxWidth === '320px'
            && (reportSizeState.exportSummary || '').includes(
                `${reportSizeState.sourceWidth} × ${reportSizeState.sourceHeight}`
            )
            && !reportSizeState.horizontalOverflow,
        `the report display choice changed pixels or failed to resize the stage: ${
            JSON.stringify(reportSizeState)
        }`);
        const reportSizeBottom = reportSizeState.footer.reportSize?.bottom ?? Number.NaN;
        check((reportSizeState.footer.estimate?.top ?? Number.NaN) >= reportSizeBottom - 1
            && (reportSizeState.footer.clear?.top ?? Number.NaN) >= (reportSizeState.footer.box?.bottom ?? Number.NaN) - 1
            && aligned(reportSizeState.footer.format, reportSizeState.footer.reportSize, 'left')
            && (reportSizeState.footer.primary?.bottom as number) <= (reportSizeState.footer.box?.top as number)
            && reportSizeState.estimateColors.warning.strong
                === reportSizeState.estimateColors.neutral.strong
            && reportSizeState.estimateColors.warning.note
                === reportSizeState.estimateColors.neutral.note,
        `photo feedback precedes its options or the control grid is misaligned: ${
            JSON.stringify({
                footer: reportSizeState.footer,
                estimateColors: reportSizeState.estimateColors,
            })
        }`);
        if (process.env.BPB_VERIFY_PHOTO_SIZE_SCREENSHOT) {
            await photoPage.evaluate(() => scrollTo(0, document.body.scrollHeight));
            await photoPage.screenshot({
                path: process.env.BPB_VERIFY_PHOTO_SIZE_SCREENSHOT,
                fullPage: true,
            });
        }
        await photoPage.setViewportSize({ width: 520, height: 800 });
        const narrowReportSizeState = await photoPage.evaluate(() => {
            const visible = [...document.querySelectorAll<PageElement>('[data-report-width-control]')]
                .find(control => !control.hidden && control.offsetParent);
            const controlRect = visible?.getBoundingClientRect();
            return {
                horizontalOverflow:
                    document.documentElement.scrollWidth > document.documentElement.clientWidth,
                bodyWidth: document.body.getBoundingClientRect().width,
                controlWidth: controlRect?.width,
                controlLeft: controlRect?.left,
                controlRight: controlRect?.right,
                stageWidth: (document.getElementById('photo-stage') as PageElement | null)?.getBoundingClientRect().width,
                footerHeight: document.querySelector<PageElement>('.topo-details')?.getBoundingClientRect().height,
            };
        });
        check(!narrowReportSizeState.horizontalOverflow
            && narrowReportSizeState.controlWidth! <= narrowReportSizeState.bodyWidth
            && narrowReportSizeState.controlLeft! >= 0
            && narrowReportSizeState.controlRight! <= narrowReportSizeState.bodyWidth
            && narrowReportSizeState.stageWidth! <= 320.5
            && narrowReportSizeState.footerHeight! < 500,
        `the narrow report-size control overflowed: ${JSON.stringify(narrowReportSizeState)}`);
        if (process.env.BPB_VERIFY_PHOTO_SIZE_NARROW_SCREENSHOT) {
            await photoPage.evaluate(() => scrollTo(0, document.body.scrollHeight));
            await photoPage.screenshot({
                path: process.env.BPB_VERIFY_PHOTO_SIZE_NARROW_SCREENSHOT,
                fullPage: true,
            });
        }
        if (originalPhotoViewport) await photoPage.setViewportSize(originalPhotoViewport!);
        await photoPage.locator('[data-report-width]').first().selectOption('640');
        await waitForPageCondition(photoPage, async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.reportImageWidth === 640,
        null, { timeout: 5000 });

        // Every other extension panel honors the Light/Dark setting; this page
        // shipped following only the OS color scheme.
        const setVerificationTheme = (theme: string) => patchVerificationSettings(photoPage, { theme });
        await setVerificationTheme('dark');
        await photoPage.goto(`chrome-extension://${extensionId}/photos/photos.html`);
        const photoThemeState = await photoPage.waitForFunction(() => {
            const theme = document.documentElement.getAttribute('data-bpb-theme');
            if (theme !== 'dark') return false;
            // Resolve the shared palette's dark background through the browser
            // rather than pinning a literal here: this check is about the page
            // honoring the setting, and a hardcoded colour would have to be
            // re-pinned — silently, and possibly wrongly — on every repaint.
            const probe = document.createElement('div');
            probe.style.color = 'var(--dark-bg)';
            document.body.append(probe);
            const panelDark = getComputedStyle(probe).color;
            probe.remove();
            return {
                theme,
                panelDark,
                background: getComputedStyle(document.body).backgroundColor,
                // Native selects, ranges, and scrollbars follow color-scheme,
                // not the custom properties.
                colorScheme: getComputedStyle(document.documentElement).colorScheme,
                // The palette is one file for every panel; a page painting from
                // its own copy is the drift this consolidated away.
                sharedSheet: [...document.styleSheets].some(sheet => /\/css\/panel\.css$/.test(sheet.href || '')),
            };
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(photoThemeState?.background === photoThemeState?.panelDark
            && photoThemeState!.colorScheme === 'dark'
            && photoThemeState!.sharedSheet === true,
        `the photo page ignored the extension's dark theme on a light OS: ${JSON.stringify({
            photoThemeState,
            photoErrors,
        })}`);
        await setVerificationTheme('system');
        await photoPage.close();

        let buddyRequests = 0;
        let fallbackReportRequests = 0;
        const signedInBuddyUrl = 'https://www.peakbagger.com/report/report.aspx?r=b';
        await context.route(signedInBuddyUrl, route => {
            fallbackReportRequests++;
            return route.fulfill({ status: 200, contentType: 'text/html', body: buddyListFixture });
        });
        // The custom-list workspace is its own page now; drive it there, then
        // return optionsPage to Settings for the sidebar and backup checks.
        await optionsPage.goto(`chrome-extension://${extensionId}/options/favorites.html`);
        await optionsPage.evaluate(installBuddyTabDiagnostics);
        await optionsPage.evaluate(({ signedInBuddyUrl, buddyListFixture }) => {
            window.__bpbNativeFetch = window.fetch;
            window.__bpbBuddyRequests = 0;
            window.__bpbBuddyRequestTimes = [];
            window.__bpbBuddyHelperReads = [];
            window.__bpbNativeTabMessage = chrome.tabs.sendMessage;
            type Forward = (...args: unknown[]) => unknown;
            interface BuddyReadResponse { url?: string; cache?: { fetchedAt?: string; ownerCid?: number; entries?: unknown[] } }
            (chrome.tabs as unknown as { sendMessage: Forward }).sendMessage = function (...args: unknown[]) {
                const forward = window.__bpbNativeTabMessage as unknown as Forward;
                if ((args[1] as { type?: string } | undefined)?.type !== 'BUDDY_PAGE_READ' || typeof args.at(-1) !== 'function') {
                    return forward.apply(chrome.tabs, args);
                }
                const callback = args.at(-1) as (response?: BuddyReadResponse) => void;
                const record = { at: Date.now(), tabId: args[0] };
                window.__bpbBuddyHelperReads.push(record);
                args[args.length - 1] = (response?: BuddyReadResponse) => {
                    Object.assign(record, { done: Date.now(), error: chrome.runtime.lastError?.message,
                        url: response?.url, fetchedAt: response?.cache?.fetchedAt,
                        ownerCid: response?.cache?.ownerCid, entries: response?.cache?.entries?.length });
                    callback(response);
                };
                return forward.apply(chrome.tabs, args);
            };
            (window as PageResult).fetch = async (input: PageResult, init: PageResult) => {
                if (String(input) !== signedInBuddyUrl) return window.__bpbNativeFetch(input, init);
                const request = ++window.__bpbBuddyRequests;
                window.__bpbBuddyRequestTimes.push(Date.now());
                if (request === 1) {
                    return { status: 200, headers: {}, text: async () => buddyListFixture };
                }
                if (request === 4) {
                    return {
                        status: 403,
                        headers: {},
                        text: async () => '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>',
                    };
                }
                return { status: 500, headers: {}, text: async () => 'fixture failure' };
            };
        }, { signedInBuddyUrl, buddyListFixture });
        const buddyCacheHint = await optionsPage.locator('#favorites-buddy-cache-hint').textContent();
        check(/saved copy of your Buddy List for up to 7 days/.test(buddyCacheHint || '')
            && /may not appear immediately; choose Refresh now/.test(buddyCacheHint || ''),
        `the Buddy source did not explain its saved-copy freshness: ${JSON.stringify(buddyCacheHint)}`);
        // Reproduce an older worker's null reply before any report fetch. A
        // missing route must give extension recovery, never a claimed load/save.
        const beforeMissingWorker = await optionsPage.evaluate(async () => {
            window.__bpbBuddyNativeRuntimeMessage = chrome.runtime.sendMessage;
            (chrome.runtime as PageResult).sendMessage = function (...args: PageResult[]) {
                if (args[0]?.type === 'BUDDY_CACHE_UPDATE' && args[0].phase === 'begin') {
                    return new Promise((resolve: PageResult) => { window.__bpbReleaseMissingBuddyWorker = () => resolve(null); });
                }
                return (window.__bpbBuddyNativeRuntimeMessage as PageResult).apply(chrome.runtime, args);
            };
            return JSON.stringify(await chrome.storage.local.get<StoredRecords>(['bpbBuddyCache', 'bpbFavoriteClimbers']));
        });
        const buddyAction = optionsPage.locator('#favorites-refresh-buddies');
        const buddyActionBefore: PageResult = await buddyAction.boundingBox();
        const buddyThemeBefore = await optionsPage.locator('html').getAttribute('data-bpb-theme');
        try {
            await buddyAction.click();
            await optionsPage.waitForFunction(() => typeof window.__bpbReleaseMissingBuddyWorker === 'function'
                && (document.getElementById('favorites-buddy-status') as PageElement | null)!.textContent === 'Refreshing…');
            const buddyActionPending = await buddyAction.boundingBox();
            await optionsPage.evaluate(() => window.__bpbReleaseMissingBuddyWorker());
            await optionsPage.waitForFunction(() => !(document.getElementById('favorites-refresh-buddies') as PageElement | null)!.disabled);
            const missingWorker = await optionsPage.evaluate(async () => ({
                text: (document.getElementById('favorites-buddy-status') as PageElement | null)!.textContent,
                link: !!(document.getElementById('favorites-buddy-status') as PageElement | null)!.querySelector<PageElement>('a'),
                requests: window.__bpbBuddyRequests,
                saved: JSON.stringify(await chrome.storage.local.get<StoredRecords>(['bpbBuddyCache', 'bpbFavoriteClimbers'])),
            }));
            check(/Reload the extension, then reload this page/.test(missingWorker.text)
                && !/loaded|could not save|reach Peakbagger/.test(missingWorker.text)
                && !missingWorker.link && missingWorker.requests === 0 && missingWorker.saved === beforeMissingWorker,
            `an unavailable Buddy worker gave misleading recovery or changed data: ${JSON.stringify(missingWorker)}`);
            const buddyActionFailed = await buddyAction.boundingBox();
            check([buddyActionPending, buddyActionFailed].every(box => box && buddyActionBefore
                && ['x', 'y', 'width', 'height'].every(key => Math.abs((box as PageResult)[key] - buddyActionBefore[key]) <= 1)),
            `the Buddy refresh action moved through pending/error: ${JSON.stringify({ buddyActionBefore, buddyActionPending, buddyActionFailed })}`);
            if (buddyScreenshotDir) {
                await mkdir(buddyScreenshotDir, { recursive: true });
                for (const width of [1000, 390]) {
                    await optionsPage.setViewportSize({ width, height: 760 });
                    for (const theme of ['light', 'dark']) {
                        await optionsPage.locator('html').evaluate((html, value) => { (html as HTMLElement).dataset.bpbTheme = value; }, theme);
                        await optionsPage.screenshot({ path: path.join(buddyScreenshotDir, `buddy-worker-unavailable-${width}-${theme}.png`), fullPage: true });
                    }
                }
            }
        } finally {
            await optionsPage.evaluate(() => { chrome.runtime.sendMessage = window.__bpbBuddyNativeRuntimeMessage; });
            await optionsPage.locator('html').evaluate((html, theme) => {
                if (theme === null) html.removeAttribute('data-bpb-theme');
                else (html as HTMLElement).dataset.bpbTheme = theme;
            }, buddyThemeBefore);
            await optionsPage.setViewportSize(verificationViewport!);
        }
        await optionsPage.locator('#favorites-refresh-buddies').click();
        const buddyRefresh = await waitForPageCondition(optionsPage, async () => {
            const cache = (await chrome.storage.local.get<StoredRecords>('bpbBuddyCache')).bpbBuddyCache;
            const status = (document.getElementById('favorites-buddy-status') as PageElement | null)?.textContent || '';
            return cache?.entries?.length === 6 && /6 buddies/.test(status)
                ? { ownerCid: cache.ownerCid, entries: cache.entries.length, status }
                : false;
        }, null, { timeout: 5000 }).catch(() => null);
        buddyRequests = await optionsPage.evaluate(() => window.__bpbBuddyRequests);
        check(buddyRequests === 1 && buddyRefresh?.ownerCid === 900001 && buddyRefresh?.entries === 6,
            `the options Buddy refresh did not use the direct signed-in report: ${JSON.stringify({ buddyRequests, buddyRefresh })}`);
        if (process.env.BPB_VERIFY_FAVORITES_BUDDY_SCREENSHOT) {
            await optionsPage.locator('.content').screenshot({ path: process.env.BPB_VERIFY_FAVORITES_BUDDY_SCREENSHOT });
        }

        await optionsPage.locator('#favorites-refresh-buddies').click();
        const buddyRecovery = await optionsPage.waitForFunction(() => {
            const status = (document.getElementById('favorites-buddy-status') as PageElement | null);
            const link = status?.querySelector<PageElement>('a');
            return /temporarily unavailable \(HTTP 500\)/.test(status?.textContent || '') && link
                ? { label: link.textContent, href: link.href }
                : false;
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        buddyRequests = await optionsPage.evaluate(() => window.__bpbBuddyRequests);
        check(buddyRequests === 2
            && buddyRecovery?.label === 'Open Buddy List'
            && buddyRecovery?.href === signedInBuddyUrl,
        `the options Buddy recovery did not point back to the direct report: ${JSON.stringify({ buddyRequests, buddyRecovery })}`);

        await optionsPage.locator('input[name="favorites-source"][value="custom"]').check();
        if (!await optionsPage.locator('.favorites-buddy-options').evaluate((node: HTMLDetailsElement) => node.open)) {
            await optionsPage.locator('.favorites-buddy-options summary').click();
        }
        await optionsPage.locator('#favorites-mirror-buddies').click();
        const importRecovery = await optionsPage.waitForFunction(() => {
            const status = (document.getElementById('favorites-import-status') as PageElement | null);
            const link = status?.querySelector<PageElement>('a');
            return !status?.hidden
                && /temporarily unavailable \(HTTP 500\)/.test(status?.textContent || '')
                && link
                ? { label: link.textContent, href: link.href }
                : false;
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        buddyRequests = await optionsPage.evaluate(() => window.__bpbBuddyRequests);
        check(buddyRequests === 3
            && importRecovery?.label === 'Open Buddy List'
            && importRecovery?.href === signedInBuddyUrl,
        `the custom import failure was not persistent and actionable: ${JSON.stringify({ buddyRequests, importRecovery })}`);

        const fallbackBuddyUrl = `https://www.peakbagger.com:${port}/report/report.aspx?r=b`;
        const workingBuddyPage = await context.newPage();
        await workingBuddyPage.goto(fallbackBuddyUrl);
        // Loading this real report also starts its own worker-owned cache
        // write. Finish that transaction before the independent import takes
        // its snapshot; racing them correctly trips the product's stale guard.
        const workingBuddyCache = await waitForBuddyReportCache(optionsPage, workingBuddyPage,
            { ownerCid: 900001, count: 6 });
        // This models a real Settings click and keeps Chrome from throttling
        // the initiating extension page's fallback deadline as a background
        // tab while the helper itself opens inactive.
        await optionsPage.bringToFront();
        await waitForPageCondition(optionsPage, async () =>
            (await chrome.tabs.getCurrent())?.active === true,
        null, { timeout: 5000 });
        await optionsPage.locator('#favorites-sync-buddies').click();
        await waitForCondition(
            () => context.pages().filter((page: Page) => page.url() === fallbackBuddyUrl).length === 2,
            { description: 'the first-party Buddy helper navigation', timeoutMs: 5000 }
        ).catch(() => false);
        // The fallback opens a helper tab that loads the real site page. That
        // round trip measures ~5.2s, and the product abandons it at 8s, so 20s
        // is ample for the import itself. This check is nonetheless one of
        // several here that flake when the machine is loaded — see
        // docs/verify-extension-load-flake.md; raising this number treats the
        // symptom and hides real regressions, so it is deliberately not raised.
        const readFallbackImport = () => optionsPage.evaluate(async () => {
            const favorites = (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers;
            const status = (document.getElementById('favorites-import-status') as PageElement | null);
            return favorites?.entries?.length === 6
                && /^6 buddies added\.$/.test(status?.textContent || '')
                ? { count: favorites.entries.length, status: status!.textContent }
                : false;
        });
        const fallbackImport = await waitForCondition(readFallbackImport, {
            description: 'the first-party Buddy import final state',
            timeoutMs: 20_000,
        }).catch(() => readFallbackImport());
        buddyRequests = await optionsPage.evaluate(() => window.__bpbBuddyRequests);
        await optionsPage.evaluate(() => {
            window.fetch = window.__bpbNativeFetch;
            chrome.tabs.sendMessage = window.__bpbNativeTabMessage;
            window.__bpbBuddyTabDiagnostics.restore();
        });
        const fallbackDebug = await optionsPage.evaluate(async () => ({
            importStatus: (document.getElementById('favorites-import-status') as PageElement | null)?.textContent || '',
            cache: (await chrome.storage.local.get<StoredRecords>('bpbBuddyCache')).bpbBuddyCache || null,
            favorites: (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers || null,
            requestTimes: window.__bpbBuddyRequestTimes,
            helperReads: window.__bpbBuddyHelperReads,
            tabCalls: window.__bpbBuddyTabDiagnostics.events,
        }));
        // Import success can precede the asynchronous tabs.remove close event.
        const fallbackCleanup = await waitForBuddyHelperCleanup(context, fallbackBuddyUrl, workingBuddyPage)
            .catch(() => ({ closed: false, urls: context.pages().map((page: Page) => page.url()) }));
        const fallbackPageUrls = fallbackCleanup.urls;
        const fallbackTabClosed = fallbackCleanup.closed;
        check(buddyRequests === 4
            && fixture!.requests.buddyReports >= 2
            && Boolean(fallbackImport)
            && (fallbackImport as { count: number }).count === 6
            && fallbackTabClosed,
        `the first-party Buddy import fallback failed or leaked its tab: ${JSON.stringify({
            buddyRequests, fallbackReportRequests, fallbackImport, fallbackTabClosed, fallbackPageUrls, workingBuddyCache,
            fallbackDebug
        })}`);
        await workingBuddyPage.close();

        // A normal Buddy List visit can repair the shared cache while this
        // page still holds the failed fetch's warning. Verify the visible
        // recovery, including the independent persistent error banner.
        const settingsBeforeBuddyRecovery = await optionsPage.evaluate(async () =>
            (await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings);
        try {
            await optionsPage.evaluate(async () => {
                window.__bpbBuddyNativeCreate = chrome.tabs.create;
                (chrome.tabs as PageResult).create = (details: PageResult, callback: PageResult) => callback({});
                (window as PageResult).fetch = async () => ({ status: 403, headers: {},
                    text: async () => '<html><head><title>Just a moment...</title></head></html>' });
                const stored = (await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings;
                await chrome.storage.sync.set({ bpbSettings: { ...stored, favoritesSource: 'buddies' } });
            });
            await optionsPage.waitForFunction(() => !(document.getElementById('favorites-buddy-panel') as PageElement | null)!.hidden);
            await optionsPage.locator('#favorites-refresh-buddies').click();
            await optionsPage.waitForFunction(() => !(document.getElementById('status-error') as PageElement | null)!.hidden
                && /human check/.test((document.getElementById('favorites-buddy-status') as PageElement | null)!.textContent));
            if (buddyScreenshotDir) {
                await mkdir(buddyScreenshotDir, { recursive: true });
                await optionsPage.screenshot({ path: path.join(buddyScreenshotDir, 'buddy-challenged-wide.png'), fullPage: true });
                await optionsPage.setViewportSize({ width: 390, height: 760 });
                await optionsPage.screenshot({ path: path.join(buddyScreenshotDir, 'buddy-challenged-narrow.png'), fullPage: true });
            }
            await optionsPage.evaluate(async () => {
                const cache = (await chrome.storage.local.get<StoredRecords>('bpbBuddyCache')).bpbBuddyCache;
                await chrome.storage.local.set({ bpbBuddyCache: { ...cache, fetchedAt: Date.now() } });
            });
            const repairedBuddyStatus = await optionsPage.waitForFunction(() => {
                const status = (document.getElementById('favorites-buddy-status') as PageElement | null)!.textContent;
                return /^6 buddies · updated just now$/.test(status) && (document.getElementById('status-error') as PageElement | null)!.hidden;
            }).then(() => true).catch(() => false);
            check(repairedBuddyStatus, 'a fresh signed-in Buddy List did not clear the stale challenge warning and banner');
            if (buddyScreenshotDir) {
                await optionsPage.screenshot({ path: path.join(buddyScreenshotDir, 'buddy-recovered-narrow.png'), fullPage: true });
                await optionsPage.setViewportSize(verificationViewport!);
                await optionsPage.screenshot({ path: path.join(buddyScreenshotDir, 'buddy-recovered-wide.png'), fullPage: true });
            }
        } finally {
            await optionsPage.evaluate(async previous => {
                chrome.tabs.create = window.__bpbBuddyNativeCreate;
                window.fetch = window.__bpbNativeFetch;
                await chrome.storage.sync.set({ bpbSettings: previous });
            }, settingsBeforeBuddyRecovery);
            await optionsPage.setViewportSize(verificationViewport!);
        }

        await optionsPage.evaluate(async ({ signedInBuddyUrl, buddyListFixture }) => {
            const current = (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers;
            await chrome.storage.local.set({
                bpbFavoriteClimbers: {
                    schemaVersion: 1,
                    entries: [
                        { cid: 900099, name: 'Manual Favorite', addedAt: 1, source: 'manual' },
                        // Tolerate an absent list. Checks are collected and
                        // reported at the end, so a preceding failure must not
                        // be turned into an unrelated TypeError here — that
                        // discards the whole report and hides which check
                        // actually failed.
                        ...(current?.entries || []),
                    ],
                },
            });
            window.__bpbMirrorBuddyRequests = 0;
            (window as PageResult).fetch = async (input: PageResult, init: PageResult) => {
                if (String(input) !== signedInBuddyUrl) return window.__bpbNativeFetch(input, init);
                window.__bpbMirrorBuddyRequests++;
                return { status: 200, headers: {}, text: async () => buddyListFixture };
            };
        }, { signedInBuddyUrl, buddyListFixture });
        await optionsPage.locator('.favorite-item[data-cid="900099"]').waitFor({ state: 'visible', timeout: 5000 });
        const favoriteSourceCounts = await optionsPage.evaluate(() => Object.fromEntries(
            [...document.querySelectorAll<PageElement>('[data-favorites-source-filter]')].map(button => [
                button.dataset.favoritesSourceFilter,
                button.querySelector<PageElement>('[data-favorites-source-count]')?.textContent || '',
            ])
        ));
        await optionsPage.locator('[data-favorites-source-filter="manual"]').click();
        const manualFavoritesFiltered = await optionsPage.waitForFunction(() => {
            const rows = [...document.querySelectorAll<PageElement>('.favorite-item')];
            return rows.length === 1 && rows[0].dataset.cid === '900099'
                && (document.getElementById('favorites-count') as PageElement | null)?.textContent === '1 of 7 favorites';
        }, null, { timeout: 5000 }).then(() => true).catch(() => false);
        await optionsPage.locator('[data-favorites-source-filter="buddy"]').click();
        const buddyFavoritesFiltered = await optionsPage.waitForFunction(() =>
            document.querySelectorAll<PageElement>('.favorite-item').length === 6
                && !document.querySelector<PageElement>('.favorite-item[data-cid="900099"]')
                && (document.getElementById('favorites-count') as PageElement | null)?.textContent === '6 of 7 favorites',
        null, { timeout: 5000 }).then(() => true).catch(() => false);
        check(favoriteSourceCounts.all === '7'
            && favoriteSourceCounts.buddy === '6'
            && favoriteSourceCounts.manual === '1'
            && manualFavoritesFiltered
            && buddyFavoritesFiltered,
        `the custom Favorites source counts or filters were wrong: ${JSON.stringify({
            favoriteSourceCounts, manualFavoritesFiltered, buddyFavoritesFiltered
        })}`);
        await optionsPage.locator('[data-favorites-source-filter="all"]').click();
        await optionsPage.locator('.favorite-item[data-cid="900099"]').waitFor({ state: 'visible', timeout: 5000 });
        if (!await optionsPage.locator('.favorites-buddy-options').evaluate((node: HTMLDetailsElement) => node.open)) {
            await optionsPage.locator('.favorites-buddy-options summary').click();
        }
        await optionsPage.locator('#favorites-mirror-buddies').click();
        const mirrorConfirmation = await waitForPageCondition(optionsPage, async () => {
            const dialog = (document.getElementById('favorites-mirror-confirmation') as PageElement | null);
            const favorites = (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers;
            return dialog && !dialog.hidden && favorites?.entries?.length === 7
                ? {
                    role: dialog.getAttribute('role'),
                    text: dialog.textContent || '',
                    confirm: (document.getElementById('favorites-mirror-confirm') as PageElement | null)?.textContent || '',
                    focused: document.activeElement?.id || '',
                }
                : false;
        }, null, { timeout: 5000 }).catch(() => null);
        check(mirrorConfirmation?.role === 'alertdialog'
            && /0 buddies will be added\. 1 custom favorite will be removed\./.test(mirrorConfirmation.text)
            && /exactly match your 6 current buddies/.test(mirrorConfirmation.text)
            && /undo for 6 seconds/.test(mirrorConfirmation.text)
            && mirrorConfirmation.confirm === 'Replace custom list'
            && mirrorConfirmation.focused === 'favorites-mirror-cancel',
        `the Buddy mirror did not stop at an explicit destructive confirmation: ${JSON.stringify(mirrorConfirmation)}`);
        if (process.env.BPB_VERIFY_FAVORITES_MIRROR_SCREENSHOT) {
            await optionsPage.locator('.content').screenshot({ path: process.env.BPB_VERIFY_FAVORITES_MIRROR_SCREENSHOT });
        }
        const addButtonHeight = await optionsPage.locator('#favorites-add-button').evaluate(button => button.getBoundingClientRect().height);
        check(addButtonHeight >= 32 && addButtonHeight <= 36,
            `the Add action must stay compact on one line, not collapse into a vertical label: ${addButtonHeight}px`);
        await optionsPage.locator('#favorites-mirror-cancel').click();
        const mirrorCancelled = await optionsPage.evaluate(async () => {
            const favorites = (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers;
            return (document.getElementById('favorites-mirror-confirmation') as PageElement | null)?.hidden === true
                && favorites?.entries?.some((entry: { cid: number }) => entry.cid === 900099);
        });
        check(mirrorCancelled, 'cancelling the Buddy mirror changed custom favorites');

        await optionsPage.evaluate(() => {
            const dialog = (document.getElementById('favorites-mirror-confirmation') as PageElement | null);
            window.__bpbNativeRuntimeSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
            window.__bpbHeldReplacement = null;
            window.__bpbReplacementDismissals = 0;
            window.__bpbReplacementWasHidden = dialog!.hidden;
            window.__bpbReplacementObserver = new MutationObserver(() => {
                if (dialog!.hidden && !window.__bpbReplacementWasHidden) {
                    window.__bpbReplacementDismissals++;
                }
                window.__bpbReplacementWasHidden = dialog!.hidden;
            });
            window.__bpbReplacementObserver.observe(dialog as Node, {
                attributes: true,
                attributeFilter: ['hidden'],
            });
            chrome.runtime.sendMessage = message => {
                if ((message as PageResult)?.type !== 'FAVORITES_MUTATE' || (message as PageResult).mutation?.kind !== 'replace') {
                    return window.__bpbNativeRuntimeSendMessage(message);
                }
                return new Promise((resolve: PageResult) => { window.__bpbHeldReplacement = resolve; });
            };
        });
        if (!await optionsPage.locator('.favorites-buddy-options').evaluate((node: HTMLDetailsElement) => node.open)) {
            await optionsPage.locator('.favorites-buddy-options summary').click();
        }
        await optionsPage.locator('#favorites-mirror-buddies').click();
        await optionsPage.locator('#favorites-mirror-confirmation').waitFor({ state: 'visible', timeout: 5000 });
        const reviewedReplacement = await optionsPage.locator('#favorites-mirror-confirmation-detail').textContent();
        await optionsPage.locator('#favorites-mirror-confirm').click();
        const mirrorBusy = await optionsPage.waitForFunction(() => {
            const dialog = (document.getElementById('favorites-mirror-confirmation') as PageElement | null);
            const confirm = (document.getElementById('favorites-mirror-confirm') as PageElement | null);
            const cancel = (document.getElementById('favorites-mirror-cancel') as PageElement | null);
            return dialog?.getAttribute('aria-busy') === 'true'
                && document.activeElement === dialog
                && confirm?.disabled
                && cancel?.disabled
                && typeof window.__bpbHeldReplacement === 'function'
                ? {
                    focused: document.activeElement.id,
                    busy: dialog.getAttribute('aria-busy'),
                    confirmDisabled: confirm.disabled,
                    cancelDisabled: cancel.disabled,
                }
                : false;
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(mirrorBusy?.focused === 'favorites-mirror-confirmation'
            && mirrorBusy.busy === 'true'
            && mirrorBusy.confirmDisabled
            && mirrorBusy.cancelDisabled,
        `the active Buddy replacement had no deliberate busy focus state: ${JSON.stringify(mirrorBusy)}`);
        if (process.env.BPB_VERIFY_FAVORITES_BUSY_SCREENSHOT) {
            await optionsPage.locator('.content').screenshot({
                path: process.env.BPB_VERIFY_FAVORITES_BUSY_SCREENSHOT,
            });
        }
        const busyStayedOpen = await optionsPage.evaluate(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            (document.getElementById('favorites-mirror-cancel') as PageElement | null)!
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            const dialog = (document.getElementById('favorites-mirror-confirmation') as PageElement | null);
            return !dialog!.hidden && dialog!.getAttribute('aria-busy') === 'true';
        });
        check(busyStayedOpen, 'Escape or Cancel dismissed an in-progress Buddy replacement');
        await optionsPage.evaluate(() => {
            window.__bpbHeldReplacement!({
                ok: false,
                error: { code: 'unavailable', message: 'browser verification failure' },
            });
            window.__bpbHeldReplacement = null;
        });
        const retryableReplacement = await optionsPage.waitForFunction(expectedImpact => {
            const dialog = (document.getElementById('favorites-mirror-confirmation') as PageElement | null);
            const confirm = (document.getElementById('favorites-mirror-confirm') as PageElement | null);
            const cancel = (document.getElementById('favorites-mirror-cancel') as PageElement | null);
            return !dialog!.hidden
                && !dialog!.hasAttribute('aria-busy')
                && document.activeElement === confirm
                && !confirm!.disabled
                && !cancel!.disabled
                && (document.getElementById('favorites-mirror-confirmation-detail') as PageElement | null)?.textContent === expectedImpact
                ? {
                    focused: document.activeElement!.id,
                    dismissals: window.__bpbReplacementDismissals,
                }
                : false;
        }, reviewedReplacement, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(retryableReplacement?.focused === 'favorites-mirror-confirm'
            && retryableReplacement.dismissals === 0,
        `the failed Buddy replacement was not retryable in place: ${JSON.stringify(retryableReplacement)}`);
        await optionsPage.evaluate(() => {
            chrome.runtime.sendMessage = window.__bpbNativeRuntimeSendMessage;
        });
        const buddyRequestsBeforeRetry = await optionsPage.evaluate(() => window.__bpbMirrorBuddyRequests);
        await optionsPage.locator('#favorites-mirror-confirm').click();
        const mirrorApplied = await waitForPageCondition(optionsPage, async () => {
            const favorites = (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers;
            const status = (document.getElementById('favorites-import-status') as PageElement | null)?.textContent || '';
            return favorites?.entries?.length === 6
                && !favorites.entries.some((entry: { cid: number }) => entry.cid === 900099)
                && /Mirror complete: 0 added, 1 removed/.test(status)
                ? {
                    dismissals: window.__bpbReplacementDismissals,
                    hidden: (document.getElementById('favorites-mirror-confirmation') as PageElement | null)?.hidden,
                    buddyRequests: window.__bpbMirrorBuddyRequests,
                }
                : false;
        }, null, { timeout: 5000 }).catch(() => null);
        check(mirrorApplied?.hidden
            && mirrorApplied.dismissals === 1
            && mirrorApplied.buddyRequests === buddyRequestsBeforeRetry,
        `retrying the Buddy mirror reloaded or failed to dismiss exactly once: ${JSON.stringify({
            buddyRequestsBeforeRetry, mirrorApplied
        })}`);
        await optionsPage.evaluate(() => {
            window.__bpbReplacementObserver.disconnect();
            window.fetch = window.__bpbNativeFetch;
        });

        if (process.env.BPB_VERIFY_FAVORITES_SCREENSHOT) {
            await optionsPage.locator('.content').screenshot({ path: process.env.BPB_VERIFY_FAVORITES_SCREENSHOT });
        }
        if (process.env.BPB_VERIFY_FAVORITES_NARROW_SCREENSHOT) {
            const previousViewport = optionsPage.viewportSize();
            await optionsPage.setViewportSize({ width: 480, height: 760 });
            await optionsPage.locator('#favorites-source-filter').scrollIntoViewIfNeeded();
            await optionsPage.screenshot({ path: process.env.BPB_VERIFY_FAVORITES_NARROW_SCREENSHOT });
            if (previousViewport) await optionsPage.setViewportSize(previousViewport!);
        }
        if (process.env.BPB_VERIFY_FAVORITES_DARK_SCREENSHOT) {
            // The theme control lives on Settings; on this page set it through
            // the worker, which the shared panel-theme bootstrap reflects.
            const setTheme = (theme: string) => patchVerificationSettings(optionsPage, { theme });
            await setTheme('dark');
            await optionsPage.waitForFunction(() => document.documentElement.getAttribute('data-bpb-theme') === 'dark');
            await optionsPage.locator('.content').screenshot({ path: process.env.BPB_VERIFY_FAVORITES_DARK_SCREENSHOT });
            await setTheme('system');
        }

        await optionsPage.evaluate(async () => {
            const entries = Array.from({ length: 1500 }, (_, index) => ({
                cid: 100000 + index,
                name: index === 1498
                    ? 'Navigation Alpine Climber 1499'
                    : `Navigation Scale Climber ${String(index + 1).padStart(4, '0')}`,
                addedAt: index,
                source: index % 2 ? 'buddy' : 'manual',
            }));
            const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
            await Promise.all([
                chrome.storage.sync.set({
                    bpbSettings: { ...bpbSettings, favoritesSource: 'custom' },
                }),
                chrome.storage.local.set({
                    bpbFavoriteClimbers: { schemaVersion: 1, entries },
                }),
            ]);
        });
        const scaleFavoritesRendered = await optionsPage.waitForFunction(() =>
            document.querySelectorAll<PageElement>('.favorite-item').length === 1500,
        null, { timeout: 10000 }).then(() => true).catch(() => false);
        const fullFavoriteCount = await optionsPage.locator('#favorites-count').textContent();
        await optionsPage.locator('#favorites-search').fill('alpin clmber 1499');
        const fuzzyFavoriteSearch = await optionsPage.waitForFunction(() => {
            const rows = [...document.querySelectorAll<PageElement>('.favorite-item')];
            const count = (document.getElementById('favorites-count') as PageElement | null)?.textContent || '';
            return rows.length === 1 && count === '1 of 1,500 favorites'
                ? { name: rows[0].querySelector<PageElement>('.favorite-name')?.textContent || '', count }
                : false;
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(fullFavoriteCount === '1,500 favorites'
            && fuzzyFavoriteSearch?.name === 'Navigation Alpine Climber 1499',
        `the real 1,500-row custom list did not report or fuzzy-filter its total: ${JSON.stringify({
            fullFavoriteCount, fuzzyFavoriteSearch
        })}`);
        await optionsPage.locator('#favorites-search').fill('');
        await optionsPage.waitForFunction(() => document.querySelectorAll<PageElement>('.favorite-item').length === 1500,
            null, { timeout: 10000 });

        // Back to Settings for the sidebar scroll-spy: the workspace list moved
        // off this page, but the page stays tall enough (map, backup, about) to
        // exercise an instant long-distance jump to the drafts anchor.
        await optionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
        const settingsNavigationViewport = optionsPage.viewportSize();
        try {
            await verifySettingsNavigation({
                navigate: hash => optionsPage.goto(`chrome-extension://${extensionId}/options/options.html${hash}`),
                evaluate: ((fn: PageResult, arg: PageResult) => optionsPage.evaluate(fn, arg)) as PageResult,
                resize: (width, height) => optionsPage.setViewportSize({ width, height }),
                click: selector => optionsPage.locator(selector).click(),
                toggle: selector => optionsPage.locator(selector).press('Space'),
                back: () => optionsPage.goBack(),
                forward: () => optionsPage.goForward(),
                wait: fn => optionsPage.waitForFunction(fn, null, { timeout: 5000 }),
                screenshot: process.env.BPB_VERIFY_SETTINGS_NAVIGATION_SCREENSHOT_DIR ? name => optionsPage.screenshot({
                    path: path.join(process.env.BPB_VERIFY_SETTINGS_NAVIGATION_SCREENSHOT_DIR!, `${name}.png`),
                }) : null,
            });
        } finally {
            await optionsPage.setViewportSize(settingsNavigationViewport!);
            await optionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
        }
        const longDistanceNavigation = await optionsPage.evaluate(() => {
            const content = document.querySelector<PageElement>('.content');
            const target = (document.getElementById('drafts') as PageElement | null);
            const link = document.querySelector<PageElement>('.side-nav a[href="#drafts"]');
            const previousBehavior = content!.style.scrollBehavior;
            content!.style.scrollBehavior = 'auto';
            content!.scrollTop = 0;
            void content!.scrollTop;
            if (previousBehavior) content!.style.scrollBehavior = previousBehavior;
            else content!.style.removeProperty('scroll-behavior');

            const margin = parseFloat(getComputedStyle(target!).scrollMarginTop) || 0;
            const distance = () => target!.getBoundingClientRect().top
                - content!.getBoundingClientRect().top - margin;
            const before = distance();
            link!.click();
            return {
                before,
                after: distance(),
                viewportHeight: content!.clientHeight,
                scrollTop: content!.scrollTop,
                hash: location.hash,
            };
        });
        check(scaleFavoritesRendered
            && longDistanceNavigation.before > Math.min(longDistanceNavigation.viewportHeight * 2, 1200)
            && Math.abs(longDistanceNavigation.after) <= 2
            && longDistanceNavigation.scrollTop > 0
            && longDistanceNavigation.hash === '#drafts',
        `the favorites list did not scale, or long-distance sidebar navigation was not instant: ${JSON.stringify({
            scaleFavoritesRendered, longDistanceNavigation
        })}`);

        await optionsPage.evaluate(async () => {
            const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
            await Promise.all([
                chrome.storage.sync.set({
                    bpbSettings: { ...bpbSettings, favoritesSource: 'custom', theme: 'dark' },
                }),
                chrome.storage.local.set({
                    bpbFavoriteClimbers: { schemaVersion: 1, entries: [] },
                }),
            ]);
        });
        const climberPageUrl = `https://www.peakbagger.com:${port}/climber/climber.aspx?cid=900002`;
        // The first visit writes the authoritative dark preference into the
        // page-local mirror. Probe the next navigation from document creation:
        // this is the cache-served/refresh path where Brave exposed a white
        // first frame even though the final DOM looked correct. Use a dedicated
        // page so the reload does not contaminate the Buddy-action fixture's
        // one-load/one-refresh contract below.
        const startupPage = await context.newPage();
        await startupPage.setViewportSize({ width: 536, height: 500 });
        await startupPage.goto(climberPageUrl, { waitUntil: 'load' });
        await startupPage.waitForFunction(() =>
            document.documentElement.getAttribute('data-bpb-theme') === 'dark'
                && localStorage.getItem('bpbThemePref') === 'dark',
        null, { timeout: 5000 });
        await startupPage.addInitScript(() => {
            const probe: PageResult = {
                addedStyles: [],
                firstFrame: null,
            };
            window.__bpbThemeStartupProbe = probe;
            const observer = new MutationObserver(mutations => {
                for (const mutation of mutations) {
                    for (const node of mutation.addedNodes) {
                        if (node instanceof HTMLStyleElement && node.id) {
                            probe.addedStyles.push(node.id);
                        }
                    }
                }
            });
            observer.observe(document, { childList: true, subtree: true });
            const recordFirstFrame = () => {
                const root = document.documentElement;
                if (!root) {
                    requestAnimationFrame(recordFirstFrame);
                    return;
                }
                probe.firstFrame = {
                    theme: root.getAttribute('data-bpb-theme'),
                    background: getComputedStyle(root!).backgroundColor,
                };
                observer.disconnect();
            };
            requestAnimationFrame(recordFirstFrame);
        });
        await startupPage.reload({ waitUntil: 'load' });
        const startupProbe = await startupPage.waitForFunction(() =>
            window.__bpbThemeStartupProbe?.firstFrame ? window.__bpbThemeStartupProbe : false,
        null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        const fallbackIndex = startupProbe?.addedStyles?.indexOf('bpb-site-dark-fallback') ?? -1;
        const fullThemeIndex = startupProbe?.addedStyles?.indexOf('bpb-site-dark') ?? -1;
        check(startupProbe?.firstFrame?.theme === 'dark'
            && startupProbe.firstFrame.background === 'rgb(24, 26, 27)'
            && fallbackIndex >= 0
            && fullThemeIndex > fallbackIndex,
        `the dark bootstrap did not own the first refresh frame: ${JSON.stringify(startupProbe)}`);
        await startupPage.close();

        const climberPage = await context.newPage();
        await climberPage.setViewportSize({ width: 536, height: 500 });
        await climberPage.goto(climberPageUrl, { waitUntil: 'load' });
        await climberPage.locator('#bpb-climber-favorite').waitFor({ state: 'visible', timeout: 5000 });
        const favoriteToggle = await climberPage.evaluate(() => {
            const heading = document.querySelector<PageElement>('#TitleLabel h1');
            const host = (document.getElementById('TitleLabel') as PageElement | null);
            const button = (document.getElementById('bpb-climber-favorite') as PageElement | null);
            const headingRect = heading!.getBoundingClientRect();
            const buttonRect = button!.getBoundingClientRect();
            const caption = [...document.querySelectorAll<PageElement>('span')]
                .find(element => element.textContent.trim() === '(Updated every 24 hours)');
            const captionColor = caption ? getComputedStyle(caption!).color : '';
            const captionSurface = caption?.closest<PageElement>('table.gray');
            const captionBackground = captionSurface ? getComputedStyle(captionSurface!).backgroundColor : '';
            const parseRgb = (value: string) => (value.match(/\d+(?:\.\d+)?/g) || []).slice(0, 3).map(Number);
            const luminance = (value: string) => {
                const [r, g, b] = parseRgb(value).map(channel => {
                    const normalized = channel / 255;
                    return normalized <= 0.04045
                        ? normalized / 12.92
                        : Math.pow((normalized + 0.055) / 1.055, 2.4);
                });
                return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const contrast = captionColor && captionBackground
                ? (Math.max(luminance(captionColor), luminance(captionBackground)) + 0.05)
                    / (Math.min(luminance(captionColor), luminance(captionBackground)) + 0.05)
                : 0;
            const headerLink = document.querySelector<PageElement>('.mainbanner a');
            return {
                text: button!.textContent,
                label: button!.getAttribute('aria-label'),
                title: button!.title,
                pressed: button!.getAttribute('aria-pressed'),
                hostDisplay: getComputedStyle(host!).display,
                sameHost: button!.parentElement === host && heading!.parentElement === host,
                buttonWidth: buttonRect.width,
                buttonHeight: buttonRect.height,
                followsHeading: buttonRect.left >= headingRect.right - 1,
                verticallyAligned: buttonRect.top < headingRect.bottom && buttonRect.bottom > headingRect.top,
                headingFits: headingRect.left >= 0 && headingRect.right <= innerWidth,
                theme: document.documentElement.getAttribute('data-bpb-theme'),
                caption: caption ? {
                    source: caption.style.color,
                    computed: captionColor,
                    mapped: caption.style.getPropertyValue('--bpb-dark-inline-color'),
                    marked: caption.hasAttribute('data-bpb-dark-inline-color'),
                    background: captionBackground,
                    contrast,
                } : null,
                header: headerLink ? {
                    computed: getComputedStyle(headerLink!).color,
                    marked: headerLink.hasAttribute('data-bpb-dark-inline-color'),
                } : null,
            };
        });
        check(favoriteToggle?.text === '☆'
            && favoriteToggle?.label === 'Add Morgan Longlastname to your Better Peakbagger favorites'
            && favoriteToggle?.title === favoriteToggle?.label
            && favoriteToggle?.pressed === 'false'
            && ['inline-flex', 'flex'].includes(favoriteToggle?.hostDisplay)
            && favoriteToggle?.sameHost
            && favoriteToggle?.buttonWidth === 32
            && favoriteToggle?.buttonHeight === 32
            && favoriteToggle?.headingFits
            && favoriteToggle?.theme === 'dark'
            && favoriteToggle?.caption?.source === 'black'
            && favoriteToggle.caption.computed !== 'rgb(0, 0, 0)'
            && favoriteToggle.caption.mapped === favoriteToggle.caption.computed
            && favoriteToggle.caption.marked === true
            && favoriteToggle.caption.contrast >= 4.5
            && favoriteToggle?.header?.computed === 'rgb(0, 0, 0)'
            && favoriteToggle.header.marked === false,
        `the climber dark theme or favorite toggle regressed: ${JSON.stringify(favoriteToggle)}`);
        await climberPage.locator('#BuddyButton').hover();
        const nativeBuddyHover = await climberPage.waitForFunction(() => {
            const element = (document.getElementById('BuddyButton') as PageElement | null);
            const filter = element ? getComputedStyle(element!).filter : '';
            return element?.classList.contains('bpb-native-buddy-action') && filter === 'brightness(1.18)'
                ? { marked: true, filter }
                : false;
        }, null, { timeout: 1000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(nativeBuddyHover?.marked && nativeBuddyHover.filter === 'brightness(1.18)',
            `the native Buddy control lost its dark-theme hover feedback: ${JSON.stringify(nativeBuddyHover)}`);
        if (process.env.BPB_VERIFY_CLIMBER_FAVORITE_SCREENSHOT) {
            await climberPage.screenshot({ path: process.env.BPB_VERIFY_CLIMBER_FAVORITE_SCREENSHOT });
        }
        await climberPage.locator('#bpb-climber-favorite').click();
        const favoriteAppliedUi = await climberPage.waitForFunction(() => {
            const button = (document.getElementById('bpb-climber-favorite') as PageElement | null);
            return button?.textContent === '★'
                && button.getAttribute('aria-pressed') === 'true'
                ? { text: button.textContent, pressed: button.getAttribute('aria-pressed') }
                : false;
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        const favoriteAppliedStorage = await waitForPageCondition(optionsPage, async () => {
            const favorites = (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers;
            return favorites?.entries?.some((entry: { cid: number }) => entry.cid === 900002) ? favorites : false;
        }, null, { timeout: 5000 }).catch(() => null);
        check(!!favoriteAppliedUi && !!favoriteAppliedStorage,
            `the compact climber favorite toggle did not persist or fill after clicking: ${JSON.stringify({ favoriteAppliedUi, favoriteAppliedStorage })}`);

        // Reset the manual toggle, then exercise an ASP.NET UpdatePanel-style
        // form postback that replaces the native control without navigating.
        // The content script must wait for the server-updated control and the
        // refreshed report before touching favorites.
        await climberPage.locator('#bpb-climber-favorite').click();
        await waitForPageCondition(optionsPage, async () => {
            const favorites = (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers;
            return !favorites?.entries?.some((entry: { cid: number }) => entry.cid === 900002);
        }, null, { timeout: 5000 });
        const buddyMutationBaseline = {
            ...fixture!.requests,
            buddyReportStates: [...fixture!.requests.buddyReportStates],
            storage: await optionsPage.evaluate(async () =>
                chrome.storage.local.get<StoredRecords>(['bpbFavoriteClimbers', 'bpbBuddyCache'])),
        };
        await climberPage.locator('#BuddyButton').click();
        const buddyAddedUi = await climberPage.waitForFunction(() => {
            const nativeButton = (document.getElementById('BuddyButton') as PageElement | null);
            const favorite = (document.getElementById('bpb-climber-favorite') as PageElement | null);
            return nativeButton?.value === 'Remove from My Buddy List'
                && favorite?.textContent === '★'
                ? { nativeValue: nativeButton.value, favorite: favorite.textContent }
                : false;
        }, null, { timeout: 10000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        await optionsPage.bringToFront();
        const buddyAddedStorage = await optionsPage.evaluate(async () => {
            const { bpbFavoriteClimbers: favorites, bpbBuddyCache: cache } = await chrome.storage.local.get<StoredRecords>([
                'bpbFavoriteClimbers', 'bpbBuddyCache'
            ]);
            return {
                favorite: favorites?.entries?.find((entry: { cid: number }) => entry.cid === 900002) || null,
                cached: cache?.entries?.some((entry: { cid: number }) => entry.cid === 900002) || false,
            };
        });
        check(buddyAddedUi?.favorite === '★'
            && buddyAddedStorage.favorite?.source === 'buddy'
            && buddyAddedStorage.cached,
        `a confirmed native Buddy addition did not refresh and join custom favorites: ${JSON.stringify({
            buddyAddedUi, buddyAddedStorage, buddyMutationBaseline, fixtureRequests: fixture!.requests
        })}`);

        await climberPage.bringToFront();
        await climberPage.locator('#BuddyButton').click();
        await waitForCondition(
            () => fixture.requests.buddyReports - buddyMutationBaseline.buddyReports >= 2,
            { description: 'the default-removal Buddy report', timeoutMs: 10000 }
        );
        await optionsPage.bringToFront();
        const removalPreserved = await waitForPageCondition(optionsPage, async () => {
            const { bpbFavoriteClimbers: favorites, bpbBuddyCache: cache } = await chrome.storage.local.get<StoredRecords>([
                'bpbFavoriteClimbers', 'bpbBuddyCache'
            ]);
            return favorites?.entries?.some((entry: { cid: number }) => entry.cid === 900002)
                && cache?.entries && !cache.entries.some((entry: { cid: number }) => entry.cid === 900002);
        }, null, { timeout: 10000 }).then(() => true).catch(() => false);
        check(removalPreserved,
            'the default native Buddy removal did not refresh the cache while preserving the custom favorite');

        // The "Keep Buddy removals in sync" toggle lives on the favorites page;
        // this check is about the climber-page integration, so flip the setting
        // it controls through storage, exactly as that toggle's save() does.
        await optionsPage.evaluate(async () => {
            const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
            await chrome.storage.sync.set({
                bpbSettings: { ...bpbSettings, removeFavoriteWhenBuddyRemoved: true },
            });
        });
        await waitForPageCondition(optionsPage, async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.removeFavoriteWhenBuddyRemoved === true,
        null, { timeout: 10000 });
        await climberPage.bringToFront();
        await climberPage.locator('#BuddyButton').click();
        const syncedAdditionUi = await climberPage.waitForFunction(() =>
            (document.getElementById('BuddyButton') as PageElement | null)?.value === 'Remove from My Buddy List'
                && (document.getElementById('bpb-climber-favorite') as PageElement | null)?.textContent === '★',
        null, { timeout: 20000 }).then(() => true).catch(() => false);
        await optionsPage.bringToFront();
        const syncedAdditionStorage = await waitForPageCondition(optionsPage, async () => {
            const { bpbFavoriteClimbers: favorites, bpbBuddyCache: cache } = await chrome.storage.local.get<StoredRecords>([
                'bpbFavoriteClimbers', 'bpbBuddyCache'
            ]);
            return favorites?.entries?.some((entry: { cid: number }) => entry.cid === 900002)
                && cache?.entries?.some((entry: { cid: number }) => entry.cid === 900002);
        }, null, { timeout: 20000 }).then(() => true).catch(() => false);
        const syncedAdditionRequests = await waitForCondition(() =>
            fixture.requests.buddyMutations - buddyMutationBaseline.buddyMutations >= 3
                && fixture.requests.buddyReports - buddyMutationBaseline.buddyReports >= 3,
        { description: 'the opt-in Buddy addition refresh', timeoutMs: 20000 })
            .then(() => true).catch(() => false);
        check(syncedAdditionUi && syncedAdditionStorage && syncedAdditionRequests,
            `the opt-in Buddy addition did not settle before removal: ${JSON.stringify({
                syncedAdditionUi,
                syncedAdditionStorage,
                syncedAdditionRequests,
                before: buddyMutationBaseline,
                after: fixture!.requests,
            })}`);
        await climberPage.bringToFront();
        await climberPage.locator('#BuddyButton').click();
        const syncedRemovalRequests = await waitForCondition(() =>
            fixture.requests.buddyMutations - buddyMutationBaseline.buddyMutations >= 4
                && fixture.requests.buddyReports - buddyMutationBaseline.buddyReports >= 4,
        { description: 'the opt-in Buddy removal refresh', timeoutMs: 20000 })
            .then(() => true).catch(() => false);
        const removalSyncedUi = await climberPage.waitForFunction(() =>
            (document.getElementById('BuddyButton') as PageElement | null)?.value === 'Add to My Buddy List'
                && (document.getElementById('bpb-climber-favorite') as PageElement | null)?.textContent === '☆',
        null, { timeout: 20000 }).then(() => true).catch(() => false);
        await optionsPage.bringToFront();
        const removalSyncedStorage = await waitForPageCondition(optionsPage, async () => {
            const { bpbFavoriteClimbers: favorites, bpbBuddyCache: cache } = await chrome.storage.local.get<StoredRecords>([
                'bpbFavoriteClimbers', 'bpbBuddyCache'
            ]);
            return favorites?.entries && !favorites.entries.some((entry: { cid: number }) => entry.cid === 900002)
                && cache?.entries && !cache.entries.some((entry: { cid: number }) => entry.cid === 900002);
        }, null, { timeout: 20000 }).then(() => true).catch(() => false);
        const buddyMutationsStayedInPlace = await climberPage.evaluate(() => ({
            loads: sessionStorage.getItem('bpbFixtureClimberLoads'),
            url: location.href,
        }));
        check(syncedRemovalRequests && removalSyncedUi && removalSyncedStorage
            && fixture!.requests.buddyMutations - buddyMutationBaseline.buddyMutations === 4
            && fixture!.requests.buddyReports - buddyMutationBaseline.buddyReports === 4
            && buddyMutationsStayedInPlace.loads === '1'
            && buddyMutationsStayedInPlace.url === climberPageUrl,
        `opt-in Buddy removal sync or its one-refresh-per-action contract failed: ${JSON.stringify({
            removalSyncedUi,
            removalSyncedStorage,
            syncedRemovalRequests,
            buddyMutationsStayedInPlace,
            before: buddyMutationBaseline,
            after: fixture!.requests,
        })}`);
        await verifyClimberMembership({
            evaluate: (fn: () => unknown) => climberPage.evaluate(fn),
            wait: (fn: () => unknown) => climberPage.waitForFunction(fn),
            click: (selector: string) => climberPage.locator(selector).click({ force: true }),
            key: (selector: string) => climberPage.locator(selector).press('Enter'),
            resize: (width: number, height: number) => climberPage.setViewportSize({ width, height }),
            mutations: () => fixture.requests.buddyMutations,
            screenshot: process.env.BPB_VERIFY_MEMBERSHIP_SCREENSHOT_DIR ? (name: string) => climberPage.screenshot({
                path: path.join(process.env.BPB_VERIFY_MEMBERSHIP_SCREENSHOT_DIR!, `chrome-${name}.png`),
            }) : null,
        });
        await climberPage.goto(`${climberPageUrl}&hover=1`);
        await verifyClimberHoverCard({
            evaluate: (fn: () => unknown) => climberPage.evaluate(fn),
            wait: (fn: () => unknown) => climberPage.waitForFunction(fn),
            click: (selector: string) => climberPage.locator(selector).click(),
            hover: (selector: string) => climberPage.locator(selector).hover(),
            key: (selector: string, value: string) => climberPage.locator(selector).press(value),
            resize: (width: number, height: number) => climberPage.setViewportSize({ width, height }),
            screenshot: process.env.BPB_VERIFY_HOVER_CARD_SCREENSHOT_DIR ? (name: string) => climberPage.screenshot({
                path: path.join(process.env.BPB_VERIFY_HOVER_CARD_SCREENSHOT_DIR!, `chrome-${name}.png`),
            }) : null,
        });
        await climberPage.goto(climberPageUrl);
        await climberPage.waitForFunction(() => (document.getElementById('bpb-climber-ignore') as PageElement | null)?.disabled === false);
        await climberPage.locator('#bpb-climber-ignore').click();
        await climberPage.waitForFunction(() => (document.getElementById('bpb-climber-ignore') as PageElement | null)?.textContent === 'Unignore');
        await optionsPage.goto(`chrome-extension://${extensionId}/options/favorites.html#ignored`);
        await optionsPage.locator('#ignored-list .favorite-item').waitFor({ state: 'visible' });
        check(await optionsPage.locator('#ignored-tab').getAttribute('aria-selected') === 'true',
            'the ignored manager deep link did not select its accessible tab');
        if (process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR) {
            for (const theme of ['light', 'dark']) {
                await optionsPage.locator('html').evaluate((node, value) => node.dataset.bpbTheme = value, theme);
                await climberPage.locator('html').evaluate((node, value) => node.dataset.bpbTheme = value, theme);
                for (const [width, height] of [[1024, 900], [390, 844]]) {
                    await optionsPage.setViewportSize({ width, height });
                    await optionsPage.screenshot({ path: path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR!,
                        `manager-${theme}-${width}.png`) });
                }
                for (const [width, height] of [[1440, 1000], [390, 844]]) {
                    await climberPage.setViewportSize({ width, height });
                    await climberPage.screenshot({ path: path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR!,
                        `profile-${theme}-${width}.png`) });
                }
            }
        }
        await optionsPage.locator('#ignored-list .favorite-remove').click();
        await optionsPage.locator('#ignored-undo').waitFor({ state: 'visible' });
        await optionsPage.locator('#ignored-undo-button').click();
        await optionsPage.locator('#ignored-list .favorite-item').waitFor({ state: 'visible' });
        await climberPage.locator('#bpb-climber-ignore').click();
        await climberPage.waitForFunction(() => (document.getElementById('bpb-climber-ignore') as PageElement | null)?.textContent === 'Ignore');
        await optionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
        await optionsPage.setViewportSize(verificationViewport!);
        await climberPage.close();

        // The favorites controls moved to their own page; reset the settings
        // they own through storage before leaving Settings.
        await optionsPage.evaluate(async () => {
            const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
            await chrome.storage.sync.set({
                bpbSettings: {
                    ...bpbSettings,
                    removeFavoriteWhenBuddyRemoved: false,
                    favoritesSource: 'buddies',
                },
            });
        });

        // Cloudflare can accept a request from a signed-in Peakbagger page
        // while rejecting the extension worker. Exercise the shipped MAIN-
        // world bridge in real Chrome: exact allowlist, browser credential
        // policy, and bundle path all remain invisible to Node worker tests.
        const captureLoginUrl = 'https://www.peakbagger.com/Default.aspx';
        const capturePeaksUrl = 'https://www.peakbagger.com/Async/pllbb2.aspx?miny=1&maxy=2&minx=3&maxx=4';
        let captureLoginRequests = 0;
        let capturePeakRequests = 0;
        await context.route(captureLoginUrl, route => {
            captureLoginRequests++;
            // A worker-cookie view must not authorize this navigation. Only
            // the first-party page has the synthetic signed-in session here.
            try { route.request().frame(); }
            catch { return route.fulfill({ status: 200, contentType: 'text/html', body: '<form><input id="PasswordText"></form>' }); }
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<html><div>Logged in: Test Climber |
                    <a href="/climber/climber.aspx?cid=77">My Home Page</a>
                    <a href="/climber/climberedit.aspx?cid=77">Edit Account</a>
                </div></html>`,
            });
        });
        await context.route(capturePeaksUrl, route => {
            capturePeakRequests++;
            return route.fulfill({
                status: 200,
                contentType: 'text/xml',
                body: '<p><t i="7" n="Test Peak" a="1" o="2" e="3" r="4" l="Range"/></p>',
            });
        });
        const captureTransportPage = await context.newPage();
        await captureTransportPage.goto(captureLoginUrl);
        const captureTransportState: PageResult = await optionsPage.evaluate(async ({ loginUrl, peaksUrl }) => {
            const tab = (await chrome.tabs.query({})).find(candidate => candidate.url === loginUrl);
            if (!tab?.id) return { error: 'request tab not found' };
            await chrome.scripting.executeScript({
                target: { tabId: tab.id! },
                files: ['peakbagger-page.js'],
                world: 'MAIN',
            });
            const evidence = await chrome.scripting.executeScript({
                target: { tabId: tab.id! },
                func: () => globalThis.BPBPeakbaggerPage.accountEvidence(),
                world: 'MAIN',
            }).then(results => results?.[0]?.result);
            const call = (requestId: string, url: string, kind: string) => chrome.scripting.executeScript({
                target: { tabId: tab.id! },
                func: (id, requestedUrl, resource) =>
                    globalThis.BPBPeakbaggerPage.request(id, requestedUrl, resource),
                args: [requestId, url, kind],
                world: 'MAIN',
            }).then(results => results?.[0]?.result);
            const [login, peaks, refused] = await Promise.all([
                call('verify-login', loginUrl, 'html'),
                call('verify-peaks', peaksUrl, 'peaks'),
                call('verify-refused', 'https://www.peakbagger.com/climber/ClimberEdit.aspx?cid=77', 'html'),
            ]);
            return {
                evidence,
                login: { kind: (login as PageResult)?.kind, signedIn: /\bcid=77\b/.test((login as PageResult)?.text || '') },
                peaks: { kind: (peaks as PageResult)?.kind, hasPeak: /\bi="7"/.test((peaks as PageResult)?.text || '') },
                refused: (refused as PageResult)?.error?.code,
            };
        }, { loginUrl: captureLoginUrl, peaksUrl: capturePeaksUrl });
        check(captureTransportState?.evidence?.pageUrl === captureLoginUrl
            && captureTransportState.evidence.links?.length === 2
            && captureTransportState.evidence.links[0]?.label === 'My Home Page'
            && captureTransportState.evidence.links[1]?.label === 'Edit Account'
            && captureTransportState?.login?.kind === 'ok'
            && captureTransportState.login.signedIn === true
            && captureTransportState.peaks?.kind === 'ok'
            && captureTransportState.peaks.hasPeak === true
            && captureTransportState.refused === 'invalid-request'
            && captureLoginRequests === 2
            && capturePeakRequests === 1,
        `the Chrome page-context capture transport failed: ${JSON.stringify({
            captureTransportState,
            captureLoginRequests,
            capturePeakRequests,
        })}`);

        const myAscents = await optionsPage.evaluate(() => chrome.runtime.sendMessage({ type: 'PEAKBAGGER_MY_ASCENTS' }));
        check(myAscents?.ok === true && new URL(myAscents.url).searchParams.get('cid') === '77',
            `My Ascents must verify the current first-party session: ${JSON.stringify(myAscents)}`);

        // Exercise the actual worker's durable helper lease, including the
        // activation event that a VM harness can only emulate. Selection must
        // transfer ownership permanently even after the user returns to the
        // original tab; an expired never-selected exact helper remains safe to
        // reclaim. The one-shot alarms make both checks deterministic without
        // waiting for the production five-minute sweep.
        const helperLeaseState: PageResult = await optionsPage.evaluate(async loginUrl => {
            const leaseKey = 'bpbPeakbaggerHelperLeases';
            const cleanupAlarm = 'bpb-capture-cleanup';
            const wait = async (predicate: () => unknown, description: string, diagnostic: () => unknown = () => null) => {
                const deadline = Date.now() + 5000;
                while (!await predicate()) {
                    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${description}; current: ${JSON.stringify(await diagnostic())}`);
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
            };
            const optionsTab = await chrome.tabs.getCurrent();
            if (!optionsTab?.id || !Number.isInteger(optionsTab.windowId)) {
                return { error: 'options tab identity unavailable' };
            }
            const makeLease = (tab: chrome.tabs.Tab, generation: string, expiresAt: number) => ({
                tabId: tab.id!,
                generation,
                createdAt: Date.now() - 1000,
                expiresAt,
                expectedUrl: tab.url,
                adopted: false,
            });

            // Create the probe in the options tab's exact window. Playwright
            // pages are not guaranteed to share a window on every Chrome
            // floor, and activating an already-active tab emits no event.
            const adoptedHelper = await chrome.tabs.create({
                active: false,
                windowId: optionsTab.windowId,
                url: loginUrl,
            });
            await wait(async () => (await chrome.tabs.get(adoptedHelper.id!)).status === 'complete',
                'adopted helper load');
            const loadedAdoptedHelper = await chrome.tabs.get(adoptedHelper.id!);

            // Complete both navigations before the durable adoption/release
            // barriers below. Creating or removing tabs between direct lease
            // injections queues worker map mutations outside this fixture's
            // writes, which can silently replace the injected scratch lease.
            const scratch = await chrome.tabs.create({
                active: false,
                windowId: optionsTab.windowId,
                url: loginUrl,
            });
            await wait(async () => (await chrome.tabs.get(scratch.id!)).status === 'complete',
                'scratch helper load');
            const loadedScratch = await chrome.tabs.get(scratch.id!);
            await chrome.storage.session.set({
                [leaseKey]: {
                    [adoptedHelper.id!]: makeLease(
                        loadedAdoptedHelper,
                        'verify-adopted-helper',
                        Date.now() + 60_000,
                    ),
                },
            });
            await chrome.tabs.update(adoptedHelper.id!, { active: true });
            await wait(async () => {
                const leases: PageResult = (await chrome.storage.session.get<StoredRecords>(leaseKey))[leaseKey] || {};
                return leases[adoptedHelper.id!]?.adopted === true;
            }, 'durable helper adoption');
            // Do not collapse the select-and-return sequence into one browser
            // scheduling turn. Chrome 128 can coalesce those activation events;
            // wait for the worker's user-ownership transfer, then prove it
            // remains durable after returning to Settings.
            await chrome.tabs.update(optionsTab.id, { active: true });
            const expireAdoptedLease = async () => {
                const leases: PageResult = (await chrome.storage.session.get<StoredRecords>(leaseKey))[leaseKey] || {};
                const lease = leases[adoptedHelper.id!];
                if (!lease) return;
                leases[adoptedHelper.id!] = { ...lease, expiresAt: Date.now() - 1 };
                await chrome.storage.session.set({ [leaseKey]: leases });
                chrome.alarms.create(cleanupAlarm, { when: Date.now() + 50 });
            };
            await expireAdoptedLease();
            await wait(async () => {
                const leases: PageResult = (await chrome.storage.session.get<StoredRecords>(leaseKey))[leaseKey] || {};
                const lease = leases[adoptedHelper.id!];
                if (!lease) return true;
                // Returning to Settings itself emits an activation. Its queued
                // no-op lease mutation can finish after the verifier's direct
                // storage injection and restore the old future expiry once.
                // Reconcile that exact fixture race without postponing an alarm
                // while the injected expiry remains in place.
                if (lease.expiresAt > Date.now()) await expireAdoptedLease();
                return false;
            }, 'adopted helper lease release');
            const adoptedRetained = await chrome.tabs.get(adoptedHelper.id!)
                .then(() => true, () => false);
            await chrome.storage.session.set({
                [leaseKey]: {
                    [scratch.id!]: makeLease(
                        loadedScratch,
                        'verify-unadopted-helper',
                        Date.now() - 1,
                    ),
                },
            });
            chrome.alarms.create(cleanupAlarm, { when: Date.now() + 50 });
            await wait(async () => {
                const [tabGone, leases] = await Promise.all([
                    chrome.tabs.get(scratch.id!).then(() => false, () => true),
                    chrome.storage.session.get<StoredRecords>(leaseKey).then(value => value[leaseKey] || {}),
                ]);
                return tabGone && !(leases as PageResult)[scratch.id!];
            }, 'unadopted helper removal', async () => ({
                tab: await chrome.tabs.get(scratch.id!).then(tab => ({
                    active: tab.active,
                    status: tab.status,
                    urlMatches: tab.url === loadedScratch.url,
                }), () => null),
                lease: ((await chrome.storage.session.get<StoredRecords>(leaseKey)) as PageResult)[leaseKey as string]?.[scratch.id!] || null,
                alarm: await chrome.alarms.get(cleanupAlarm),
            }));
            const leasesAfterCleanup: PageResult = (await chrome.storage.session.get<StoredRecords>(leaseKey))[leaseKey] || {};
            await chrome.tabs.remove(adoptedHelper.id!);
            chrome.alarms.create(cleanupAlarm, { periodInMinutes: 5 });
            return {
                adoptedRetained,
                unadoptedRemoved: !leasesAfterCleanup[scratch.id!],
            };
        }, captureLoginUrl).catch(error => ({ error: String(error) }));
        check(helperLeaseState.adoptedRetained === true
            && helperLeaseState.unadoptedRemoved === true,
        `the Chrome worker helper lease did not preserve adoption or reclaim scratch safely: ${JSON.stringify(helperLeaseState)}`);
        await captureTransportPage.close();
        await context.unroute(captureLoginUrl);
        await context.unroute(capturePeaksUrl);

        await optionsPage.locator('#theme').selectOption('system');
        // The Capitol fixture has one exact regression signature. Do not let
        // the host or browser locale silently choose metric units and turn a
        // compatibility-floor check into a locale assertion.
        await optionsPage.locator('#units').selectOption('imperial');
        await waitForPageCondition(optionsPage, async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.units === 'imperial',
        null, { timeout: 5000 });
        await optionsPage.close();

        // Opening a popup as a tab grants no activeTab permission. Chrome 128
        // omits even that extension tab's URL, unlike current Chrome. Select a
        // known host-permitted fixture so this unsupported-activity assertion
        // exercises the same authorized tab metadata on both versions.
        const popupActiveUrl = `https://www.peakbagger.com:${port}/popup-active-tab.html`;
        await context.route(popupActiveUrl, route => route.fulfill({ contentType: 'text/html',
            body: '<!doctype html><title>Popup active-tab fixture</title><p>Peakbagger fixture</p>' }));
        const popupActivePage = await context.newPage();
        await popupActivePage.goto(popupActiveUrl);
        const popupPage = await context.newPage();
        await popupActivePage.bringToFront();
        await popupPage.goto(`chrome-extension://${extensionId}/popup/popup.html`);
        const popupState = await popupPage.waitForFunction(() => {
            const text = (document.getElementById('state') as PageElement | null)?.textContent || '';
            return /Open an activity to begin/.test(text) ? text : false;
        }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        const popupDiagnostics = popupState ? null : await popupPage.evaluate(async () => ({
            state: (document.getElementById('state') as PageElement | null)?.textContent,
            tabs: (await chrome.tabs.query({ active: true, currentWindow: true })).map(tab => ({
                id: tab.id!, url: tab.url, active: tab.active,
            })),
        }));
        check(/Garmin Connect or Strava/.test(popupState || ''),
            `the Chrome popup did not query its real active tab and render the worker response: ${JSON.stringify({ popupState, popupDiagnostics })}`);
        await popupPage.close();
        await popupActivePage.close();
        await context.unroute(popupActiveUrl);
    }

    const openAscent = async () => {
        const page = await context.newPage();
        const runtimeErrors: string[] = [];
        page.on('pageerror', (error: Error) => runtimeErrors.push(String(error)));
        page.on('console', (message: ConsoleMessage) => {
            if (message.type() === 'error') runtimeErrors.push(message.text());
        });
        await page.goto(`https://www.peakbagger.com:${port}/climber/ascent.aspx?aid=1`, { waitUntil: 'load' });
        try {
            await page.waitForFunction(() => {
                const panel = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
                const status = panel?.querySelector<PageElement>('.bpb-gpx-stats')?.textContent || '';
                const legendButtons = panel?.querySelectorAll<PageElement>('#bpb-gpx-chart-legend button').length || 0;
                const toggle = (document.getElementById('bpb-terrain-toggle') as PageElement | null);
                const sun = panel?.querySelector<PageElement>('.bpb-sun-calculator');
                return /^Interactive Stats:/.test(status)
                    && legendButtons === 2
                    && (document.getElementById('bpb-ascent-table-resize-handle') as PageElement | null)
                    && toggle?.disabled === false
                    && sun?.querySelector<PageElement>('.bpb-sun-calculator__toggle')?.disabled === false
                    && sun?.querySelector<PageElement>('.bpb-sun-calculator__summary')?.textContent.includes('Trailhead')
                    && /Sunrise.*\d{2}:\d{2} AM.*Sunset.*\d{2}:\d{2} PM/.test(
                        sun?.querySelector<PageElement>('.bpb-sun-calculator__header-events')?.textContent || '');
            }, null, { timeout: 15_000 });
        } catch (error) {
            const domState = await page.evaluate(() => ({
                url: location.href,
                title: document.title,
                isolatedWorldReady: document.documentElement.getAttribute('data-bpb-theme'),
                stats: document.querySelector<PageElement>('#bpb-gpx-analysis .bpb-gpx-stats')?.textContent || null,
                legendButtons: document.querySelectorAll<PageElement>('#bpb-gpx-chart-legend button').length,
                terrainDisabled: (document.getElementById('bpb-terrain-toggle') as PageElement | null)?.disabled ?? null,
                body: (document.body?.innerText || '').slice(0, 500),
            })).catch((readError: Error) => ({ unavailable: readError.message }));
            const current = { ...domState, runtimeErrors, priorFailures: [...failures] };
            throw new Error(
                `Timed out waiting for the analyzer's final visible state; current value: ${JSON.stringify(current)}`,
                { cause: error },
            );
        }
        return page;
    };

    const readToggle = (page: Page) => page.evaluate(() => {
        const button = (document.getElementById('bpb-terrain-toggle') as PageElement | null);
        return {
            // theme.js imports settings in the isolated-world bundle, so this
            // attribute proves that bundle initialized there.
            isolatedWorldReady: document.documentElement.getAttribute('data-bpb-theme'),
            analyzerPanel: !!(document.getElementById('bpb-gpx-analysis') as PageElement | null),
            stats: document.querySelector<PageElement>('#bpb-gpx-analysis div')?.textContent || '',
            exists: !!button,
            hidden: button ? button.hasAttribute('hidden') : null,
            display: button ? getComputedStyle(button!).display : null,
            visible: button ? button.getBoundingClientRect().width > 0 : null,
            disabled: button ? button.disabled : null,
            title: button ? button.title : null
        };
    });

    // Terminal GPX failures must not leave the semantics or focus order of a
    // chart that never materialized. Exercise the shipped MAIN-world bundle
    // over the same isolated HTTPS Peakbagger origin as the successful chart.
    const verifyTerminalAnalyzerFailures = async () => {
        const unavailableCases = [
            ['retry', /temporarily unavailable/i, true],
            ['signed-out', /sign in/i, true],
            ['missing', /could not find/i, false],
            ['challenge', /human check/i, true],
            ['invalid-xml', /could not parse/i, false],
            ['invalid-root', /document root is not GPX/i, false],
            ['timeout', /too long/i, true],
            ['no-points', /No track points/i, false],
            ['no-valid-points', /No valid track points/i, false],
        ];
        const retryErrors: string[] = [];
        const unavailablePage = await context.newPage();
        unavailablePage.on('pageerror', (error: Error) => retryErrors.push(String(error)));
        unavailablePage.on('console', (message: ConsoleMessage) => {
            if (message.type() === 'error') retryErrors.push(message.text());
        });
        for (const [analyzerCase, expectedMessage, retryable] of unavailableCases) {
            const page = unavailablePage;
            await page.goto(
                `https://www.peakbagger.com:${port}/climber/ascent.aspx?aid=analyzer-${analyzerCase}`,
                { waitUntil: 'load' },
            );
            const unavailable = await page.waitForFunction(() => {
                const panel = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
                const stats = panel?.querySelector<PageElement>('.bpb-gpx-stats');
                if (!panel || stats?.dataset.state !== 'error') return false;
                const canvas = panel.querySelector<PageElement>('canvas');
                const focusable = [...panel.querySelectorAll<PageElement>('button, select, input, [tabindex]')]
                    .filter(element => !element.disabled
                    && element.tabIndex >= 0
                    && !element.closest<PageElement>('[hidden]'));
                const iframe: PageResult = document.querySelector<PageElement>('iframe[src*="MasterMap.aspx"]');
                const mapLayers = iframe?.contentWindow?.mapsPlaceholder?.layers;
                // The failure UI and MasterMap fixture initialize independently.
                // Do not sample a null frame seam and report it as stale route
                // state; wait until the product-owned layer collection exists.
                if (!Array.isArray(mapLayers)) return false;
                return {
                    message: stats.textContent || '',
                    live: stats.getAttribute('aria-live'),
                    canvasHidden: canvas?.parentElement?.hidden === true,
                    canvasTabIndex: canvas?.tabIndex,
                    canvasRole: canvas?.getAttribute('role'),
                    canvasShortcuts: canvas?.getAttribute('aria-keyshortcuts'),
                    canvasLabel: canvas?.getAttribute('aria-label'),
                    controlsHidden: panel.querySelector<PageElement>('.bpb-gpx-controls')?.hidden === true,
                    coordinatesHidden: panel.querySelector<PageElement>('.bpb-gpx-coordinate-controls')?.hidden === true,
                    legendHidden: panel.querySelector<PageElement>('.bpb-gpx-chart-legend')?.hidden === true,
                    retryHidden: panel.querySelector<PageElement>('.bpb-gpx-retry')?.hidden === true,
                    focusable: focusable.map(element => element.className || element.id || element.textContent),
                    terrainDisabled: (document.getElementById('bpb-terrain-toggle') as PageElement | null)?.disabled === true,
                    extensionRouteLayers: mapLayers.filter(
                        layer => /^bpb-route-/.test(layer?.options?.className || '')
                    ).length,
                };
            }, null, { timeout: analyzerCase === 'timeout' ? 20_000 : 5000 })
                .then((handle: JSHandle) => handle.jsonValue())
                .catch(() => null);
            check(unavailable
            && (expectedMessage as RegExp).test(unavailable.message)
            && unavailable.live === 'polite'
            && unavailable.canvasHidden
            && unavailable.canvasTabIndex === -1
            && unavailable.canvasRole === null
            && unavailable.canvasShortcuts === null
            && !/Arrow/.test(unavailable.canvasLabel || '')
            && unavailable.controlsHidden
            && unavailable.coordinatesHidden
            && unavailable.legendHidden
            && unavailable.retryHidden === !retryable
            && unavailable.focusable.length === (retryable ? 1 : 0)
            && (!retryable || unavailable.focusable[0] === 'bpb-gpx-retry')
            && unavailable.terrainDisabled
            && unavailable.extensionRouteLayers === 0,
            `the ${analyzerCase} Analyzer failure retained stale semantics or state: ${JSON.stringify(unavailable)}`);

            const failureExplorer = await page.evaluate(() => ({
                fullScreenWithMap: Boolean(document.querySelector(
                    '.bpb-route-explorer__map-details a[href*="BigMap.aspx"]'
                )),
                downloadInsideExplorer: Boolean(document.querySelector(
                    '#bpb-route-explorer a[href*="track.gpx"]'
                )),
                retryTabIndex: document.querySelector<PageElement>('.bpb-gpx-retry')?.tabIndex,
            }));
            check(failureExplorer.fullScreenWithMap && !failureExplorer.downloadInsideExplorer
                && (!retryable || failureExplorer.retryTabIndex === 0),
            `the ${analyzerCase} Analyzer failure broke the route explorer's actions: ${JSON.stringify(failureExplorer)}`);

            if (analyzerCase === 'retry') {
            // Recover while the already-proven target is still current. A
            // resource-constrained Chrome runner may discard an inactive
            // renderer while the remaining terminal cases are exercised.
            // The panel-focus assertion above already proved that Retry is its
            // only active control. Focus that exact user-visible target before
            // activating it so host-page link order stays irrelevant.
                await page.locator('.bpb-gpx-retry').focus();
                await page.keyboard.press('Enter');
                const recoveredAnalyzer = await page.waitForFunction(() => {
                    const canvas = document.querySelector<PageElement>('#bpb-gpx-analysis canvas');
                    return canvas?.getAttribute('role') === 'application'
                    && canvas.tabIndex === 0
                    && canvas.parentElement?.hidden === false
                    && /^Interactive Stats:/.test(document.querySelector<PageElement>('.bpb-gpx-stats')?.textContent || '');
                }, null, { timeout: 15_000 }).then(() => true).catch(() => false);
                check(recoveredAnalyzer && (fixture.requests as PageResult).analyzerTracks.retry === 2,
                    `the packaged Analyzer retry did not recover exactly once: ${JSON.stringify({
                        recoveredAnalyzer,
                        requests: (fixture.requests as PageResult).analyzerTracks.retry,
                        runtimeErrors: retryErrors,
                    })}`);
            } else if (analyzerCase === 'challenge') {
                if (process.env.BPB_VERIFY_ANALYZER_ERROR_SCREENSHOT) {
                    await page.locator('#bpb-gpx-analysis').screenshot({
                        path: process.env.BPB_VERIFY_ANALYZER_ERROR_SCREENSHOT,
                    });
                }
                if (process.env.BPB_VERIFY_ANALYZER_ERROR_NARROW_SCREENSHOT) {
                    const previousViewport = page.viewportSize();
                    await page.setViewportSize({
                        width: 440,
                        height: previousViewport?.height || verificationViewport.height,
                    });
                    await page.locator('#bpb-gpx-analysis').screenshot({
                        path: process.env.BPB_VERIFY_ANALYZER_ERROR_NARROW_SCREENSHOT,
                    });
                    if (previousViewport) await page.setViewportSize(previousViewport!);
                }
                if (extensionId && process.env.BPB_VERIFY_ANALYZER_ERROR_DARK_SCREENSHOT) {
                    const themePage = await context.newPage();
                    await themePage.goto(`chrome-extension://${extensionId}/options/options.html`);
                    await patchVerificationSettings(themePage, { theme: 'dark' });
                    await page.waitForFunction(() =>
                        (document.getElementById('bpb-gpx-analysis') as PageElement | null)?.dataset.theme === 'dark',
                    null, { timeout: 5000 });
                    await page.locator('#bpb-gpx-analysis').screenshot({
                        path: process.env.BPB_VERIFY_ANALYZER_ERROR_DARK_SCREENSHOT,
                    });
                    await patchVerificationSettings(themePage, { theme: 'system' });
                    await themePage.close();
                }
            }
        }
        await unavailablePage.close();
    };
    // --- 3D off (the default): the toggle stays available but gates traffic --
    const offPage = await openAscent();
    const off = await readToggle(offPage);
    check(off.isolatedWorldReady !== null,
        'settings.js did not initialise in the isolated world (the bridge would be silent)');
    check(off.analyzerPanel, 'the GPX analyzer panel never rendered');
    const bfcacheDiagnostics: { notRestoredExplanations?: string[] }[] = [];
    const bfcacheSession = await context.newCDPSession(offPage);
    await bfcacheSession.send('Page.enable');
    bfcacheSession.on('Page.backForwardCacheNotUsed', (event: PageResult) => bfcacheDiagnostics.push(event));
    await offPage.evaluate(() => {
        window.__bpbSettingsPushes = [];
        window.addEventListener('message', event => {
            if (event.source === window && event.data?.__bpb === true
                && event.data?.dir === 'toPage' && event.data?.kind === 'push') {
                window.__bpbSettingsPushes.push(event.data);
            }
        });
    });
    const settingsProbePage = await context.newPage();
    await settingsProbePage.goto(`chrome-extension://${extensionId}/options/options.html`);
    const crossTabSettings = await settingsProbePage.evaluate(async () => {
        const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
        const original = bpbSettings.mapRouteColor || '#2457a7';
        const changed = original.toLowerCase() === '#347a3f' ? '#7a3f34' : '#347a3f';
        await chrome.storage.sync.set({ bpbSettings: { ...bpbSettings, mapRouteColor: changed } });
        return { original, changed };
    });
    const crossTabBridgeState = await offPage.waitForFunction((expected: string) => {
        const control = (document.getElementById('bpb-map-route-color') as PageElement | null);
        const push: PageResult = window.__bpbSettingsPushes?.find((message: { settings?: Record<string, unknown> }) =>
            message.settings?.mapRouteColor === expected);
        return control?.value === expected && push ? {
            control: control.value,
            snapshotRevision: push.snapshotRevision,
            throughRequestId: push.throughRequestId,
            metadataInSettings: 'snapshotRevision' in push.settings
                || 'throughRequestId' in push.settings,
        } : false;
    }, crossTabSettings.changed, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue());
    check(Number.isSafeInteger(crossTabBridgeState.snapshotRevision)
        && crossTabBridgeState.snapshotRevision > 0
        && crossTabBridgeState.throughRequestId === 0
        && !crossTabBridgeState.metadataInSettings,
    `the cross-tab settings push was unordered or leaked protocol metadata: ${JSON.stringify(crossTabBridgeState)}`);
    await settingsProbePage.evaluate(async original => {
        const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
        await chrome.storage.sync.set({ bpbSettings: { ...bpbSettings, mapRouteColor: original } });
    }, crossTabSettings.original);
    await offPage.waitForFunction((expected: string) =>
        (document.getElementById('bpb-map-route-color') as PageElement | null)?.value === expected,
    crossTabSettings.original, { timeout: 5000 });

    await offPage.evaluate(installAnalyzerBfcacheProbe);
    await offPage.goto(
        `https://www.peakbagger.com:${port}/climber/climber.aspx?cid=900002`,
        { waitUntil: 'load' },
    );
    await settingsProbePage.evaluate(async changed => {
        const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
        await chrome.storage.sync.set({ bpbSettings: { ...bpbSettings, mapRouteColor: changed } });
    }, crossTabSettings.changed);
    // A BFCache restoration does not fire DOMContentLoaded again. Waiting for
    // that event would time out precisely when the persisted path works.
    await offPage.goBack({ waitUntil: 'commit' });
    const bfcacheState = await offPage.waitForFunction(
        readAnalyzerBfcacheState,
        crossTabSettings.changed,
        { timeout: 15_000 },
    ).then((handle: JSHandle) => handle.jsonValue());
    const restoredFromBfcache = bfcacheState.token === 'preserve-this-document'
        && bfcacheState.hidePersisted === true
        && bfcacheState.showPersisted === true
        && bfcacheState.settingsGets === 1
        && bfcacheState.panels === 1
        && bfcacheState.calculators === 1
        && bfcacheState.viewports === 1
        && bfcacheState.toggles === 1;
    chromeBfcacheResult = restoredFromBfcache ? { restored: true } : {
        restored: false,
        state: bfcacheState,
        explanations: bfcacheDiagnostics.flatMap(event => event.notRestoredExplanations || []),
    };
    check(restoredFromBfcache || (bfcacheState.token === null
        && bfcacheState.panels === 1
        && bfcacheState.calculators === 1
        && bfcacheState.viewports === 1
        && bfcacheState.toggles === 1),
    `Chrome neither restored nor cleanly remounted the analyzer after history traversal: ${JSON.stringify(chromeBfcacheResult)}`);
    await settingsProbePage.evaluate(async original => {
        const { bpbSettings = {} } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
        await chrome.storage.sync.set({ bpbSettings: { ...bpbSettings, mapRouteColor: original } });
    }, crossTabSettings.original);
    await offPage.waitForFunction((expected: string) =>
        (document.getElementById('bpb-map-route-color') as PageElement | null)?.value === expected,
    crossTabSettings.original, { timeout: 5000 });
    await settingsProbePage.close();
    const ascentSplitBefore: PageResult = await offPage.evaluate(() => {
        const wrapper = (document.getElementById('bpb-ascent-table-split') as PageElement | null);
        const report = (document.getElementById('ascent-report') as PageElement | null);
        const handle = (document.getElementById('bpb-ascent-table-resize-handle') as PageElement | null);
        const summary: PageResult = (document.getElementById('ascent-summary') as PageElement | null);
        const rect = (element: PageResult) => {
            if (!element) return null;
            const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
            return { left, right, top, bottom, width, height };
        };
        return {
            display: wrapper ? getComputedStyle(wrapper!).display : null,
            children: wrapper ? [...wrapper.children].map(element => element.id) : [],
            report: rect(report),
            handle: rect(handle),
            summary: rect(summary),
            role: handle?.getAttribute('role'),
            orientation: handle?.getAttribute('aria-orientation'),
            background: handle ? getComputedStyle(handle!).backgroundColor : null,
            border: handle ? getComputedStyle(handle!).borderWidth : null,
            value: Number(handle?.getAttribute('aria-valuenow')),
        };
    });
    const splitHandleBox = await offPage.locator('#bpb-ascent-table-resize-handle').boundingBox();
    if (splitHandleBox) {
        await offPage.mouse.move(
            splitHandleBox.x + splitHandleBox.width / 2,
            splitHandleBox.y + Math.min(30, splitHandleBox.height / 2),
        );
        await offPage.mouse.down();
        await offPage.mouse.move(
            splitHandleBox.x + splitHandleBox.width / 2 + 90,
            splitHandleBox.y + Math.min(30, splitHandleBox.height / 2),
        );
        await offPage.mouse.up();
    }
    const ascentSplitAfter = await offPage.evaluate((storageKey: string) => {
        const report = (document.getElementById('ascent-report') as PageElement | null);
        const handle = (document.getElementById('bpb-ascent-table-resize-handle') as PageElement | null);
        const summary: PageResult = (document.getElementById('ascent-summary') as PageElement | null);
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(storageKey)!); } catch { /* checked below */ }
        return {
            reportWidth: report?.getBoundingClientRect().width || 0,
            summaryWidth: summary?.getBoundingClientRect().width || 0,
            value: Number(handle?.getAttribute('aria-valuenow')),
            saved: saved?.leftPercent,
        };
    }, 'pbAscentTableSplit.v1');
    check(ascentSplitBefore.display === 'grid'
        && ascentSplitBefore.children.join('|')
            === 'bpb-ascent-report-column|bpb-ascent-table-resize-handle|bpb-ascent-summary-column'
        && ascentSplitBefore.role === 'separator'
        && ascentSplitBefore.orientation === 'vertical'
        && Math.abs(ascentSplitBefore.handle?.width - 13) <= 0.5
        && ascentSplitBefore.background === 'rgba(0, 0, 0, 0)'
        && ascentSplitBefore.border === '0px'
        && (ascentSplitBefore.handle?.height as number) >= 43.5
        && (ascentSplitBefore.report?.right as number) <= (ascentSplitBefore.handle?.left as number) + 1
        && (ascentSplitBefore.handle?.right as number) <= (ascentSplitBefore.summary?.left as number) + 1
        && ascentSplitAfter.reportWidth > (ascentSplitBefore.report?.width as number) + 70
        && ascentSplitAfter.summaryWidth < (ascentSplitBefore.summary?.width as number) - 70
        && ascentSplitAfter.value > ascentSplitBefore.value
        && Math.abs(ascentSplitAfter.saved - ascentSplitAfter.value) <= 1,
    `the packaged ascent table split did not mount, drag, or persist correctly: before=${
        JSON.stringify(ascentSplitBefore)} after=${JSON.stringify(ascentSplitAfter)}`);
    if (process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT) {
        await offPage.locator('#bpb-ascent-table-split').screenshot({
            path: process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT,
        });
    }
    const detailsPage = await context.newPage();
    try {
        await detailsPage.setViewportSize({ width: 1200, height: 800 });
        await detailsPage.goto(`https://www.peakbagger.com:${port}/climber/ascent.aspx?layout=details`);
        const detailsHandle = detailsPage.locator('#bpb-ascent-table-resize-handle');
        await detailsHandle.waitFor();
        await detailsHandle.press('End');
        check(await detailsHandle.getAttribute('aria-valuenow') === '75',
            'the details-only ascent split did not mount or resize');
        if (process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT) {
            await detailsPage.locator('#bpb-ascent-table-split').screenshot({
                path: `${process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT}.details.png`,
            });
        }
        await detailsPage.setViewportSize({ width: 600, height: 800 });
        check(!await detailsHandle.isVisible(), 'the details-only ascent did not stack on narrow screens');
        if (process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT) {
            await detailsPage.locator('#bpb-ascent-table-split').screenshot({
                path: `${process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT}.details-stacked.png`,
            });
        }
    } finally {
        await detailsPage.close();
    }
    const imagePage = await context.newPage();
    try {
        await imagePage.setViewportSize({ width: 1200, height: 800 });
        await imagePage.goto(`https://www.peakbagger.com:${port}/climber/ascent.aspx?layout=images`);
        const imageHandle = imagePage.locator('#bpb-ascent-table-resize-handle');
        await imageHandle.waitFor();
        await imagePage.waitForFunction(() => {
            const images = [...document.querySelectorAll<PageElement>('#ascent-report img')];
            return images.length === 5 && images.every(image => image.complete && image.naturalWidth);
        });
        const imageAttributes = () => imagePage.locator('#ascent-report img').evaluateAll(images =>
            images.map(image => [image.getAttribute('width'), image.getAttribute('height')]));
        const originalAttributes = await imageAttributes();
        const checkImageLayout = async (label: string, { stacked = false, wide = false } = {}) => {
            const state = await imagePage.evaluate(() => {
                const rect = (element: PageResult) => {
                    const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
                    return { left, right, top, bottom, width, height };
                };
                return {
                    report: rect((document.getElementById('ascent-report') as PageElement | null)),
                    handle: rect((document.getElementById('bpb-ascent-table-resize-handle') as PageElement | null)),
                    summary: rect((document.getElementById('ascent-summary') as PageElement | null)),
                    images: [...document.querySelectorAll<PageElement>('#ascent-report img')].map(image => ({
                        ...rect(image), cell: rect(image.closest<PageElement>('td')), id: image.alt,
                    })),
                    viewport: innerWidth,
                    pageWidth: document.documentElement.scrollWidth,
                };
            });
            check(state.pageWidth <= state.viewport
                && (stacked ? state.summary.top >= state.report.bottom
                    : state.report.right <= state.handle.left + 1
                        && state.handle.right <= state.summary.left + 1)
                && state.images.every(image => image.width > 0
                    && image.right <= image.cell.right + 1
                    && Math.abs(image.width / image.height
                        - (image.id.endsWith('authored-ratio') ? 3.2 : 1.6)) < 0.02
                    && image.width <= (image.id.endsWith('height-only') ? 320
                        : image.id.endsWith('original') ? 1200 : 640) + 1)
                && (!wide || state.images.every(image => image.id.endsWith('original')
                    || Math.abs(image.width - (image.id.endsWith('height-only') ? 320 : 640)) <= 1)),
            `ascent image layout failed (${label}): ${JSON.stringify(state)}`);
        };
        for (const theme of ['light', 'dark']) {
            await imagePage.locator('html').evaluate((html, value) => {
                (html as HTMLElement).dataset.bpbTheme = value;
            }, theme);
            await imagePage.setViewportSize({ width: 1200, height: 800 });
            await imageHandle.press('Home');
            await checkImageLayout(`${theme} narrow report`);
            if (process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT) {
                await imagePage.locator('#bpb-ascent-table-split').screenshot({
                    path: `${process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT}.${theme}-narrow.png`,
                });
            }
            await imageHandle.press('End');
            await checkImageLayout(`${theme} restored report`, { wide: true });
            await imagePage.setViewportSize({ width: 600, height: 800 });
            await checkImageLayout(`${theme} stacked`, { stacked: true });
            if (process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT) {
                await imagePage.locator('#bpb-ascent-table-split').screenshot({
                    path: `${process.env.BPB_VERIFY_ASCENT_LAYOUT_SCREENSHOT}.${theme}-stacked.png`,
                });
            }
        }
        check(JSON.stringify(await imageAttributes()) === JSON.stringify(originalAttributes),
            'resizing an ascent rewrote saved image dimensions');
    } finally {
        await imagePage.close();
    }
    check(/Interactive Stats: 17\.53 miles \| 5735 ft gain \| Time: 36h 20m/.test(off.stats)
        && /Adjusted GPX metrics \(raw GPX \+15824 ft gain\)/.test(off.stats),
    `the packaged analyzer did not produce the Capitol regression metrics: ${off.stats.slice(0, 160)}`);
    const metricSource = await readCompressedGpxFixture('capitol-2021-segment-order.gpx.gz.b64');
    const sourcePointCount = (metricSource.match(/<trkpt\b/g) || []).length;
    check(await offPage.locator('.bpb-gpx-point-count').textContent() === ` · ${sourcePointCount.toLocaleString()} points`,
        'the GPX note must show the source count, not the sampled chart count');
    const metricViewport = offPage.viewportSize();
    try {
        for (const width of [1000, 430]) {
            await offPage.setViewportSize({ width, height: 760 });
            // Resize may replace the metric note between locator resolution and
            // evaluation. Resolve the connected header and measure it atomically.
            const geometry = await waitForPageCondition(offPage, () => {
                const note = document.querySelector<PageElement>('.bpb-gpx-metric-note');
                const count = note?.querySelector<PageElement>('.bpb-gpx-point-count');
                const header = note?.closest<PageElement>('.bpb-gpx-header');
                if (!count || !header?.isConnected) return false;
                const full = note!.getBoundingClientRect();
                if (full.width <= 0 || full.height <= 0) return false;
                const countBox = count.getBoundingClientRect();
                const headerHeight = header.getBoundingClientRect().height;
                count.hidden = true;
                const without = note!.getBoundingClientRect();
                const withoutHeaderHeight = header.getBoundingClientRect().height;
                count.hidden = false;
                return { height: full.height, previousHeight: without.height, headerHeight, withoutHeaderHeight,
                    countFits: countBox.right <= full.right + 1 && full.right <= innerWidth,
                    oneLine: Math.abs(full.height - countBox.height) < 1 };
            });
            check(geometry.countFits && geometry.oneLine
                && geometry.height === geometry.previousHeight
                && geometry.headerHeight === geometry.withoutHeaderHeight,
            `GPX point count increased the header height or clipped at ${width}px: ${JSON.stringify(geometry)}`);
            if (process.env.BPB_VERIFY_GPX_METRICS_SCREENSHOT) {
                await offPage.locator('.bpb-gpx-header').screenshot({ path: `${process.env.BPB_VERIFY_GPX_METRICS_SCREENSHOT}.${width}.png` });
            }
        }
    } finally {
        await offPage.setViewportSize(metricViewport!);
    }
    const segmentPage = await context.newPage();
    const segmentSettings = await context.newPage();
    await segmentSettings.goto(`chrome-extension://${extensionId}/options/options.html`);
    const savedSegmentTheme = await segmentSettings.evaluate(async () =>
        ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.theme || 'system');
    try {
        for (const theme of ['light', 'dark']) {
            await patchVerificationSettings(segmentSettings, { theme });
            await verifyGpxSegments({
                navigate: () => segmentPage.goto(`https://www.peakbagger.com:${port}/climber/ascent.aspx?aid=analyzer-suspect`),
                evaluate: (fn: () => unknown) => segmentPage.evaluate(fn),
                resize: (width: number, height: number) => segmentPage.setViewportSize({ width, height }),
                click: (selector: string) => segmentPage.locator(selector).click(),
                press: (selector: string, key: string) => segmentPage.locator(selector).press(key),
                wait: (fn: () => unknown) => segmentPage.waitForFunction(fn),
                screenshot: process.env.BPB_VERIFY_GPX_SEGMENTS_SCREENSHOT ? (name: string) => segmentPage.locator('#bpb-gpx-analysis').screenshot({
                    path: `${process.env.BPB_VERIFY_GPX_SEGMENTS_SCREENSHOT}.${theme}.${name}.png`,
                }) : null,
            });
        }
    } finally {
        await patchVerificationSettings(segmentSettings, { theme: savedSegmentTheme });
        await segmentSettings.close();
        await segmentPage.close();
    }
    const coordinateCanvas = offPage.locator('#bpb-gpx-analysis canvas');
    const capitolChartState = await offPage.evaluate(readAnalyzerChartState);
    check(capitolChartState?.labels?.join('|') === 'Elevation by Distance|Elevation by Time'
        && capitolChartState.pointCounts?.every((count: number) => count <= capitolChartState.pointBudget)
        && capitolChartState.pointCounts?.every((count: number) => count >= 2)
        && capitolChartState.breakCounts?.join('|') === '0|0'
        && capitolChartState.animation === false,
    `the packaged analyzer reintroduced a Capitol chart break: ${JSON.stringify(capitolChartState)}`);
    const scalePage = await context.newPage();
    await scalePage.setViewportSize({ width: 520, height: 760 });
    await scalePage.addInitScript(() => {
        window.__bpbScaleFrameGaps = [];
        let previous: PageResult = 0;
        window.__bpbResetScaleFrameGaps = () => {
            window.__bpbScaleFrameGaps = [];
            previous = 0;
        };
        const record = (now: number) => {
            if (previous) window.__bpbScaleFrameGaps.push(now - previous);
            previous = now;
            requestAnimationFrame(record);
        };
        requestAnimationFrame(record);
    });
    await scalePage.goto(
        `https://www.peakbagger.com:${port}/climber/ascent.aspx?aid=analyzer-scale`,
        { waitUntil: 'domcontentloaded' },
    );
    const narrowScaleState = await scalePage.waitForFunction(
        readScaleChartState,
        null,
        { timeout: 30_000 },
    ).then((handle: JSHandle) => handle.jsonValue());
    check(narrowScaleState.animation === false
        && narrowScaleState.sourceIndexes.includes(0)
        && narrowScaleState.sourceIndexes.includes(19_999)
        && narrowScaleState.rawElevations.includes(200)
        && narrowScaleState.rawElevations.includes(3_000),
    `the 20,000-point narrow Chrome chart lost endpoints/extrema or animation bounds: ${JSON.stringify(narrowScaleState)}`);
    await scalePage.locator('#bpb-gpx-analysis canvas').press('ArrowRight');
    const narrowSelected = await scalePage.locator('#bpb-gpx-coordinate-status').textContent();
    const narrowSun = await scalePage.locator('.bpb-sun-calculator__summary').textContent();
    await scalePage.evaluate(() => {
        window.__bpbScaleChart = globalThis.Chart.getChart(
            document.querySelector<PageElement>('#bpb-gpx-analysis canvas'));
        window.__bpbResetScaleFrameGaps();
    });
    await scalePage.setViewportSize({ width: 1100, height: 760 });
    const wideScaleState = await scalePage.waitForFunction(narrowCount => {
        const canvas = document.querySelector<PageElement>('#bpb-gpx-analysis canvas');
        const chart = canvas ? globalThis.Chart?.getChart?.(canvas) : null;
        const count = chart?.data?.datasets?.[0]?.data?.filter(point => point?._raw).length || 0;
        if (count <= narrowCount) return null;
        return {
            count,
            sameChart: chart === window.__bpbScaleChart,
            selected: (document.getElementById('bpb-gpx-coordinate-status') as PageElement | null)?.textContent || '',
            maxFrameGapMs: Math.max(0, ...window.__bpbScaleFrameGaps),
        };
    }, narrowScaleState.pointCounts[0], { timeout: 5_000 }).then((handle: JSHandle) => handle.jsonValue());
    check(/Selected point 1 of /.test(narrowSelected || '') && /°/.test(narrowSun || '')
        && wideScaleState!.sameChart
        && /Selected point 1 of /.test(wideScaleState!.selected)
        && wideScaleState!.maxFrameGapMs < 1_000,
    `the 20,000-point Chrome chart lost interaction/selection or exceeded its latency bound: ${JSON.stringify({
        narrowSelected, narrowSun, wideScaleState,
    })}`);
    await scalePage.close();
    const analyzerSunState = await offPage.evaluate(() => {
        const panel = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
        const coordinates = panel?.querySelector<PageElement>('.bpb-gpx-coordinate-controls');
        const sun = panel?.querySelector<PageElement>('.bpb-sun-calculator');
        const legend = panel?.querySelector<PageElement>('#bpb-gpx-chart-legend');
        const canvasContainer = panel?.querySelector<PageElement>('canvas')?.parentElement;
        const rootRect = sun?.getBoundingClientRect();
        return {
            exists: Boolean(sun),
            hasDateInput: Boolean(sun?.querySelector<PageElement>('input[type="date"]')),
            collapsed: sun?.querySelector<PageElement>('.bpb-sun-calculator__panel')?.hidden === true,
            summary: sun?.querySelector<PageElement>('.bpb-sun-calculator__summary')?.textContent || '',
            events: sun?.querySelector<PageElement>('.bpb-sun-calculator__header-events')?.textContent || '',
            disabled: sun?.querySelector<PageElement>('.bpb-sun-calculator__toggle')?.disabled === true,
            legendBeforeChart: Boolean((legend?.compareDocumentPosition(canvasContainer!) as number) & Node.DOCUMENT_POSITION_FOLLOWING),
            feedbackAfterChart: Boolean((canvasContainer?.compareDocumentPosition(coordinates!) as number) & Node.DOCUMENT_POSITION_FOLLOWING),
            afterChart: Boolean((coordinates?.compareDocumentPosition(sun!) as number) & Node.DOCUMENT_POSITION_FOLLOWING),
            insidePanel: Boolean(rootRect) && rootRect!.left >= panel!.getBoundingClientRect().left
                && rootRect!.right <= panel!.getBoundingClientRect().right + 1,
            borderStyle: sun ? getComputedStyle(sun!).borderStyle : null,
        };
    });
    check(analyzerSunState.exists && !analyzerSunState.hasDateInput
        && analyzerSunState.collapsed && !analyzerSunState.disabled
        && /Trailhead/.test(analyzerSunState.summary)
        && /Sunrise.*\d{2}:\d{2} AM.*Sunset.*\d{2}:\d{2} PM/.test(analyzerSunState.events)
        && analyzerSunState.legendBeforeChart && analyzerSunState.feedbackAfterChart && analyzerSunState.afterChart
        && analyzerSunState.insidePanel && analyzerSunState.borderStyle === 'solid',
    `the packaged GPX Sun calculator is missing, misplaced, unstyled, or exposed a date picker: ${JSON.stringify(analyzerSunState)}`);
    const analyzerSunToggle = offPage.locator('.bpb-sun-calculator__toggle');
    await analyzerSunToggle.click();
    await coordinateCanvas.scrollIntoViewIfNeeded();
    await offPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
        requestAnimationFrame(resolve))));
    const readOpenSunGeometry = () => offPage.evaluate(readSunCalculatorGeometry);
    const promptSunGeometry = await readOpenSunGeometry();
    const promptHoverTarget = await coordinateCanvas.evaluate((canvas: HTMLCanvasElement) => {
        const chart: PageResult = globalThis.Chart?.getChart?.(canvas);
        const meta = chart?.getSortedVisibleDatasetMetas?.()[0];
        const index = meta?.data?.length ? Math.floor(meta.data.length * 0.8) : -1;
        const point = index >= 0 ? meta.data[index]?.getCenterPoint?.() : null;
        const rect = canvas.getBoundingClientRect();
        return Number.isFinite(point?.x) && Number.isFinite(point?.y)
            ? { x: rect.left + point.x, y: rect.top + point.y }
            : null;
    });
    check(promptHoverTarget, 'the packaged Analyzer chart exposed no pre-selection hover target');
    if (promptHoverTarget) await offPage.mouse.move(promptHoverTarget.x, promptHoverTarget.y);
    const hoveredPromptSunState = promptHoverTarget ? await offPage.waitForFunction(() => {
        const calculator = document.querySelector<PageElement>('.bpb-sun-calculator');
        const summary = calculator?.querySelector<PageElement>('.bpb-sun-calculator__summary')?.textContent || '';
        if (!summary.includes('Hovered point')) return false;
        const events = calculator?.querySelector<PageElement>('.bpb-sun-calculator__header-events')?.textContent || '';
        if (!/Sunrise.*\d{2}:\d{2} AM.*Sunset.*\d{2}:\d{2} PM/.test(events)) return false;
        return { summary, layoutState: calculator?.dataset.layoutState || '' };
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null) : null;
    const hoveredPromptSunGeometry = hoveredPromptSunState ? await readOpenSunGeometry() : null;
    if (promptHoverTarget) await offPage.mouse.move(1, 1);
    const restoredPromptSunState = promptHoverTarget ? await offPage.waitForFunction(() => {
        const calculator = document.querySelector<PageElement>('.bpb-sun-calculator');
        const summary = calculator?.querySelector<PageElement>('.bpb-sun-calculator__summary')?.textContent || '';
        if (!summary.includes('Trailhead')) return false;
        return { summary, layoutState: calculator?.dataset.layoutState || '' };
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null) : null;
    const restoredPromptSunGeometry = restoredPromptSunState ? await readOpenSunGeometry() : null;
    const stableCalculatorGeometryKeys = [
        'calculatorHeight', 'toggleHeight', 'panelHeight', 'layoutHeight', 'whenHeight',
        'readingHeight', 'compassHeight', 'moonHeight', 'dayHeight', 'limitationHeight',
        'canvasTop', 'canvasHeight',
    ];
    const geometryMatches = (left: PageResult, right: PageResult, keys: string[]) => Boolean(left && right)
        && keys.every((key: string) => Math.abs(left![key] - right![key]) <= 0.5);
    check(hoveredPromptSunGeometry?.layoutState === ''
        && restoredPromptSunGeometry?.layoutState === ''
        && geometryMatches(promptSunGeometry, hoveredPromptSunGeometry,
            stableCalculatorGeometryKeys)
        && geometryMatches(promptSunGeometry, restoredPromptSunGeometry, stableCalculatorGeometryKeys),
    `the fixed GPX Sun panel moved between trailhead and hover states: ${JSON.stringify({
        promptSunGeometry,
        hoveredPromptSunGeometry,
        restoredPromptSunGeometry,
    })}`);
    await analyzerSunToggle.click();
    // The closed card shows the same preview on its header row, in the same space.
    const readClosedSun = () => offPage.evaluate(() => {
        const calculator = document.querySelector<PageElement>('.bpb-sun-calculator')!;
        const shown = (name: string) => {
            const node = calculator.querySelector<PageElement>(`.bpb-sun-calculator__${name}`)!;
            return node.getClientRects().length > 0 ? node.innerText.trim() : '';
        };
        return {
            expanded: calculator.querySelector('.bpb-sun-calculator__toggle')!.getAttribute('aria-expanded'),
            reading: shown('summary'), events: shown('header-events'),
            point: calculator.querySelector('.bpb-sun-calculator__summary')!.textContent,
            height: calculator.getBoundingClientRect().height,
            canvasTop: document.querySelector('#bpb-gpx-analysis canvas')!.getBoundingClientRect().top,
        };
    });
    const closedSunAtRest = await readClosedSun();
    if (promptHoverTarget) await offPage.mouse.move(promptHoverTarget.x, promptHoverTarget.y, { steps: 3 });
    await offPage.waitForFunction(() => document.querySelector<PageElement>('.bpb-sun-calculator')?.dataset.preview === 'true',
        null, { timeout: 5000 }).catch(() => null);
    const closedSunHovered = await readClosedSun();
    await offPage.mouse.move(1, 1);
    await offPage.waitForFunction(() => document.querySelector<PageElement>('.bpb-sun-calculator')?.dataset.preview === undefined,
        null, { timeout: 5000 }).catch(() => null);
    const closedSunRestored = await readClosedSun();
    check(closedSunAtRest.expanded === 'false' && closedSunAtRest.reading === '' && /\d{2}:\d{2} AM/.test(closedSunAtRest.events)
        && /Sun \d+° [NSEW]{1,3} · \d+° (?:above|below)/.test(closedSunHovered.reading) && closedSunHovered.events === ''
        && /Hovered point/.test(closedSunHovered.point || '')
        && closedSunHovered.height === closedSunAtRest.height && closedSunHovered.canvasTop === closedSunAtRest.canvasTop
        && JSON.stringify(closedSunRestored) === JSON.stringify(closedSunAtRest),
    `chart hover did not preview and restore the closed Sun & Moon card in place: ${JSON.stringify({
        closedSunAtRest, closedSunHovered, closedSunRestored,
    })}`);
    if (process.env.BPB_VERIFY_ANALYZER_SUN_PROMPT_SCREENSHOT) {
        const promptToggle = offPage.locator('.bpb-sun-calculator__toggle');
        await promptToggle.click();
        await offPage.locator('.bpb-sun-calculator').screenshot({
            path: process.env.BPB_VERIFY_ANALYZER_SUN_PROMPT_SCREENSHOT,
        });
        await promptToggle.click();
    }
    const unitSelect = offPage.locator('#bpb-gpx-units');
    await unitSelect.focus();
    const unitFocusState = await unitSelect.evaluate(control => {
        const style = getComputedStyle(control);
        return {
            focused: document.activeElement === control,
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
            outlineOffset: style.outlineOffset,
        };
    });
    check(unitFocusState.focused && unitFocusState.outlineStyle === 'solid'
        && unitFocusState.outlineWidth === '3px' && unitFocusState.outlineOffset === '2px',
    `the packaged unit selector lacks a non-color focus indicator: ${JSON.stringify(unitFocusState)}`);
    const chartSeriesGroup = offPage.getByRole('group', { name: 'Chart series' });
    const distanceSeriesButton = chartSeriesGroup.getByRole('button', {
        name: 'Elevation by Distance',
    });
    const timeSeriesButton = chartSeriesGroup.getByRole('button', {
        name: 'Elevation by Time',
    });
    const initialSeriesState = await chartSeriesGroup.getByRole('button').evaluateAll(buttons =>
        buttons.map(button => ({
            label: button.textContent,
            pressed: button.getAttribute('aria-pressed'),
            tabIndex: button.tabIndex,
        })));
    await distanceSeriesButton.focus();
    await offPage.keyboard.press('Tab');
    const tabbedSeries = await offPage.evaluate(() => document.activeElement?.textContent);
    await offPage.keyboard.press('Shift+Tab');
    for (const button of [distanceSeriesButton, timeSeriesButton]) {
        await button.focus();
        const before = await button.getAttribute('aria-pressed');
        await offPage.keyboard.press('Enter');
        const after = await button.getAttribute('aria-pressed');
        await offPage.keyboard.press('Enter');
        const restored = await button.getAttribute('aria-pressed');
        check(after === String(before !== 'true') && restored === before,
            `the packaged chart series button did not keyboard-toggle and restore: ${JSON.stringify({ before, after, restored })}`);
    }
    check(initialSeriesState.length === 2
        && initialSeriesState.every((item: PageResult) => item.tabIndex === 0 && /^(true|false)$/.test(item.pressed))
        && tabbedSeries === 'Elevation by Time',
    `the packaged chart legend is not a complete tab-reachable button group: ${JSON.stringify({ initialSeriesState, tabbedSeries })}`);
    await coordinateCanvas.focus();
    await coordinateCanvas.press('ArrowRight');
    const coordinateSelection = await offPage.waitForFunction(() => {
        const status = (document.getElementById('bpb-gpx-coordinate-status') as PageElement | null);
        const button = (document.getElementById('bpb-gpx-copy-coordinates') as PageElement | null);
        if (!/^Selected point \d+ of \d+:/.test(status?.textContent || '')) return false;
        const canvas = document.querySelector<PageElement>('#bpb-gpx-analysis canvas');
        const focus = canvas ? getComputedStyle(canvas) : null;
        return {
            status: status!.textContent,
            buttonEnabled: button?.disabled === false,
            focusVisible: canvas?.matches(':focus-visible') === true,
            outlineWidth: focus?.outlineWidth,
            outlineStyle: focus?.outlineStyle
        };
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
    check(coordinateSelection?.buttonEnabled
        && coordinateSelection?.focusVisible
        && coordinateSelection?.outlineWidth === '3px'
        && coordinateSelection?.outlineStyle === 'solid'
        && /Distance: /.test(coordinateSelection?.status || '')
        && /Elevation by (Distance|Time): /.test(coordinateSelection?.status || '')
        && /Time: /.test(coordinateSelection?.status || ''),
    `the analyzer keyboard selection or visible focus ring failed: ${JSON.stringify(coordinateSelection)}`);
    const selectedSun = await offPage.waitForFunction(() => {
        const calculator = document.querySelector<PageElement>('.bpb-sun-calculator');
        const summary = calculator?.querySelector<PageElement>('.bpb-sun-calculator__summary')?.textContent || '';
        const direction = calculator?.querySelector<PageElement>('.bpb-sun-calculator__direction')?.textContent || '';
        const toggle = calculator?.querySelector<PageElement>('.bpb-sun-calculator__toggle');
        const elevation = calculator?.querySelector<PageElement>('.bpb-sun-calculator__elevation')?.textContent || '';
        const moon = calculator?.querySelector<PageElement>('.bpb-sun-calculator__moon')?.textContent || '';
        const times = [...calculator?.querySelectorAll<PageElement>('.bpb-sun-calculator__event') || []];
        const daylight = calculator?.querySelector<PageElement>('.bpb-sun-calculator__daylight--main');
        const daylightRange = calculator?.querySelector<PageElement>('.bpb-sun-calculator__daylight-range');
        const daylightPath = daylightRange?.querySelector<PageElement>('.bpb-sun-calculator__daylight-path');
        const moonRange = calculator?.querySelector<PageElement>('.bpb-sun-calculator__moon-visibility-range');
        const moonPath = moonRange?.querySelector<PageElement>('.bpb-sun-calculator__moon-visibility-path');
        const moonMarker = calculator?.querySelector<PageElement>('.bpb-sun-calculator__moon-marker');
        const compass = calculator?.querySelector<PageElement>('.bpb-sun-calculator__compass-ring');
        const moonDisc = moonMarker?.querySelector<PageElement>('.bpb-sun-calculator__moon-marker-disc');
        const slider = calculator?.querySelector<PageElement>('.bpb-sun-calculator__time');
        const compassRect = compass?.getBoundingClientRect();
        const moonRect = moonDisc?.getBoundingClientRect();
        const moonRadius = compassRect && moonRect ? Math.hypot(
            moonRect.left + moonRect.width / 2 - (compassRect.left + compassRect.width / 2),
            moonRect.top + moonRect.height / 2 - (compassRect.top + compassRect.height / 2),
        ) : null;
        const moonPathStyle = moonPath ? getComputedStyle(moonPath) : null;
        const separateMoonBand = Number.isFinite(moonRadius)
            && Math.abs(compassRect!.width * 0.19 - moonRadius!) <= 1.5
            && / A 19 19 /.test(moonPath?.getAttribute('d') || '')
            && parseFloat(moonPathStyle?.strokeWidth || '0') >= 1.5
            && moonPathStyle?.stroke !== 'none'
            && compassRect!.width <= 104.5;
        return toggle?.disabled === false && /°/.test(summary) && /^Sun \d+° [NSEW]{1,3}$/.test(direction)
            && /^\d+° (?:above|below) horizon$/.test(elevation)
            && times.length === 2 && times.every(time => !time.hidden) && daylight?.hidden === false
            && daylightRange?.hasAttribute('hidden') === false && /^M /.test(daylightPath?.getAttribute('d') || '')
            && /Moon \d+° [NSEW]{1,3}/.test(moon)
            && /(?:above|below) horizon/.test(moon)
            && /(?:New Moon|Waxing|First Quarter|Full Moon|Waning|Last Quarter)/.test(moon)
            && /\d+% lit/.test(moon) && /^[0-7]$/.test(calculator!.dataset.moonPhase || '')
            && moonMarker?.hidden === false && /^rotate\(/.test(moonMarker.style.transform)
            && moonRange?.hasAttribute('hidden') === false && separateMoonBand
            && calculator!.querySelector<PageElement>('.bpb-sun-calculator__moon-icon path')?.getAttribute('d')
            && calculator!.querySelector<PageElement>('.bpb-sun-calculator__icon')
            ? {
                summary, direction, elevation, moon,
                valueText: slider?.getAttribute('aria-valuetext') || '',
                moonBandGeometry: { compass: compassRect!.width, moonRadius, path: moonPath!.getAttribute('d') },
            } : false;
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
    check(selectedSun,
        `the packaged GPX Sun calculator did not follow keyboard route selection: ${JSON.stringify(selectedSun)}`);
    if (await analyzerSunToggle.getAttribute('aria-expanded') !== 'true') await analyzerSunToggle.click();
    await coordinateCanvas.scrollIntoViewIfNeeded();
    const selectedSunGeometry = await readOpenSunGeometry();
    const analyzerSunSlider = offPage.locator('.bpb-sun-calculator__time');
    const originalSunMinute = Number(await analyzerSunSlider.inputValue());
    const originalSunClock = await offPage.locator('.bpb-sun-calculator__clock').textContent();
    const readGeometryAtMinute = async (minute: number, expectedClock: string) => {
        await analyzerSunSlider.evaluate((slider: HTMLInputElement, nextMinute: number) => {
            slider.value = String(nextMinute);
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        }, minute);
        const updated = await offPage.waitForFunction(({ nextMinute, clock }) => {
            const calculator = document.querySelector<PageElement>('.bpb-sun-calculator');
            const slider = calculator?.querySelector<PageElement>('.bpb-sun-calculator__time');
            const displayedClock = calculator?.querySelector<PageElement>('.bpb-sun-calculator__clock')?.textContent || '';
            return Number(slider?.value) === nextMinute && displayedClock === clock;
        }, { nextMinute: minute, clock: expectedClock }, { timeout: 5000 })
            .then((handle: JSHandle) => handle.jsonValue()).catch(() => false);
        if (!updated) return null;
        await offPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
            requestAnimationFrame(resolve))));
        return readOpenSunGeometry();
    };
    const morningSunGeometry = await readGeometryAtMinute(634, '10:34 AM');
    const afternoonSunGeometry = await readGeometryAtMinute(843, '02:03 PM');
    const restoredMinuteGeometry = await readGeometryAtMinute(originalSunMinute, originalSunClock!);
    check(geometryMatches(morningSunGeometry, afternoonSunGeometry,
        stableCalculatorGeometryKeys)
        && geometryMatches(selectedSunGeometry, restoredMinuteGeometry,
            stableCalculatorGeometryKeys)
        && morningSunGeometry?.overflowingText.length === 0
        && afternoonSunGeometry?.overflowingText.length === 0
        && morningSunGeometry?.overflowingContainers.length === 0
        && afternoonSunGeometry?.overflowingContainers.length === 0,
    `the fixed GPX Sun panel changed height or overflowed between 10:34 AM and 02:03 PM: ${JSON.stringify({
        morningSunGeometry,
        afternoonSunGeometry,
        selectedSunGeometry,
        restoredMinuteGeometry,
    })}`);
    const hoverTarget = await coordinateCanvas.evaluate((canvas: HTMLCanvasElement) => {
        const chart: PageResult = globalThis.Chart?.getChart?.(canvas);
        const meta = chart?.getSortedVisibleDatasetMetas?.()[0];
        const index = meta?.data?.length ? Math.floor(meta.data.length * 0.8) : -1;
        const point = index >= 0 ? meta.data[index]?.getCenterPoint?.() : null;
        const rect = canvas.getBoundingClientRect();
        return Number.isFinite(point?.x) && Number.isFinite(point?.y)
            ? { x: rect.left + point.x, y: rect.top + point.y }
            : null;
    });
    check(hoverTarget, 'the packaged Analyzer chart exposed no real hover target');
    if (hoverTarget) await offPage.mouse.move(hoverTarget.x, hoverTarget.y);
    const hoveredSun = hoverTarget ? await offPage.waitForFunction((previous: PageResult) => {
        const calculator = document.querySelector<PageElement>('.bpb-sun-calculator');
        const summary = calculator?.querySelector<PageElement>('.bpb-sun-calculator__summary')?.textContent || '';
        const valueText = calculator?.querySelector<PageElement>('.bpb-sun-calculator__time')
            ?.getAttribute('aria-valuetext') || '';
        return summary !== previous.summary && valueText !== previous.valueText
            ? { summary, valueText } : false;
    }, selectedSun, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null) : null;
    check(hoveredSun,
        `the packaged GPX Sun calculator did not preview a hovered chart point: ${JSON.stringify({ selectedSun, hoveredSun })}`);
    const hoveredSelectedSunGeometry = hoveredSun ? await readOpenSunGeometry() : null;
    if (hoverTarget) await offPage.mouse.move(1, 1);
    const restoredSun = hoverTarget ? await offPage.waitForFunction((previous: PageResult) => {
        const calculator = document.querySelector<PageElement>('.bpb-sun-calculator');
        const summary = calculator?.querySelector<PageElement>('.bpb-sun-calculator__summary')?.textContent || '';
        const valueText = calculator?.querySelector<PageElement>('.bpb-sun-calculator__time')
            ?.getAttribute('aria-valuetext') || '';
        return summary === previous.summary && valueText === previous.valueText;
    }, selectedSun, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null) : null;
    check(restoredSun,
        `the packaged GPX Sun calculator did not restore its selected point after hover: ${JSON.stringify({ selectedSun, hoveredSun })}`);
    const restoredSelectedSunGeometry = restoredSun ? await readOpenSunGeometry() : null;
    check(geometryMatches(selectedSunGeometry, hoveredSelectedSunGeometry,
        stableCalculatorGeometryKeys)
        && geometryMatches(selectedSunGeometry, restoredSelectedSunGeometry,
            stableCalculatorGeometryKeys),
    `the open GPX Sun card or chart moved between selected and hovered points: ${JSON.stringify({
        selectedSunGeometry,
        hoveredSelectedSunGeometry,
        restoredSelectedSunGeometry,
    })}`);
    // The ring is drawn on the native thumb, whose style a page cannot read.
    const sunDayLine = offPage.locator('.bpb-sun-calculator__day');
    await analyzerSunToggle.focus();
    const unfocusedSunSlider = await sunDayLine.screenshot();
    await offPage.keyboard.press('Tab');
    const sunFocusRingPainted = !unfocusedSunSlider.equals(await sunDayLine.screenshot());
    const analyzerSunBefore = await analyzerSunSlider.evaluate((slider: HTMLInputElement) => ({
        value: Number(slider.value),
        valueText: slider.getAttribute('aria-valuetext') || '',
        height: slider.getBoundingClientRect().height,
        focusVisible: slider.matches(':focus-visible'),
        horizon: slider.closest<PageElement>('.bpb-sun-calculator')?.dataset.horizon || '',
        elevation: slider.closest<PageElement>('.bpb-sun-calculator')
            ?.querySelector<PageElement>('.bpb-sun-calculator__elevation')?.textContent || '',
        chevronTransform: getComputedStyle(slider.closest<PageElement>('.bpb-sun-calculator')?.querySelector<PageElement>('.bpb-sun-calculator__chevron') as Element).transform,
    }));
    await offPage.keyboard.press('ArrowRight');
    const analyzerSunAfter = await offPage.waitForFunction((previous: PageResult) => {
        const slider = document.querySelector<PageElement>('.bpb-sun-calculator__time');
        const valueText = slider?.getAttribute('aria-valuetext') || '';
        return Number(slider?.value) === previous.value + 1 && valueText !== previous.valueText
            && /\d.*:\d.*(?:[A-Z]{2,5}|UTC)/.test(valueText)
            ? { value: Number(slider!.value), valueText }
            : false;
    }, analyzerSunBefore, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
    check(analyzerSunBefore.height >= 44 && analyzerSunBefore.focusVisible
        && sunFocusRingPainted
        && /\d.*:\d/.test(analyzerSunBefore.valueText) && analyzerSunAfter
        && /^(above|below)$/.test(analyzerSunBefore.horizon)
        && analyzerSunBefore.elevation.includes(analyzerSunBefore.horizon)
        && analyzerSunBefore.chevronTransform !== 'none',
    `the packaged GPX Sun slider lacks clock semantics, keyboard updates, focus, or target geometry: ${JSON.stringify({ analyzerSunBefore, analyzerSunAfter, sunFocusRingPainted })}`);
    const openAnalyzerSunLayout = await offPage.evaluate(() => {
        const panel = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
        const calculator = panel?.querySelector<PageElement>('.bpb-sun-calculator');
        return {
            panelOverflow: Boolean(panel) && panel!.scrollWidth > panel!.clientWidth,
            calculatorOverflow: Boolean(calculator) && calculator!.scrollWidth > calculator!.clientWidth,
            documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            calculatorColumns: calculator
                ? getComputedStyle(calculator.querySelector<PageElement>('.bpb-sun-calculator__layout')!).gridTemplateColumns
                : null,
        };
    });
    check(!openAnalyzerSunLayout.panelOverflow && !openAnalyzerSunLayout.calculatorOverflow
        && !openAnalyzerSunLayout.documentOverflow
        && openAnalyzerSunLayout.calculatorColumns?.split(' ').length === 2,
    `the open GPX Sun calculator did not adapt to its split-view column: ${JSON.stringify(openAnalyzerSunLayout)}`);
    if (await analyzerSunToggle.getAttribute('aria-expanded') === 'true') await analyzerSunToggle.click();
    await coordinateCanvas.press('ArrowRight');
    const routeScrubber = await offPage.waitForFunction(() => {
        const status = (document.getElementById('bpb-gpx-coordinate-status') as PageElement | null)?.textContent || '';
        const selected = status.match(
            /^Selected point \d+ of \d+: (-?\d+\.\d+), (-?\d+\.\d+)/
        );
        const iframe: PageResult = document.querySelector<PageElement>('iframe[src*="MasterMap.aspx"]');
        const marker = iframe?.contentWindow?.mapsPlaceholder?.layers?.find(
            (layer: PageResult) => layer?.options?.radius === 9
        );
        const raw = marker?.getLatLngs?.()[0];
        const lat = Array.isArray(raw) ? raw[0] : raw?.lat;
        const lon = Array.isArray(raw) ? raw[1] : raw?.lng;
        if (!selected || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
        if (Math.abs(lat - Number(selected[1])) > 1e-5
            || Math.abs(lon - Number(selected[2])) > 1e-5) return false;
        return { status, lat, lon };
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
    check(!!routeScrubber,
        `the analyzer keyboard selection did not move the route scrubber: ${JSON.stringify(routeScrubber)}`);
    const effectiveHeightSettingsPage = await context.newPage();
    await effectiveHeightSettingsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
    const originalHeightSettings = await effectiveHeightSettingsPage.evaluate(async () => {
        const { bpbDeviceSettings } = await chrome.storage.local.get<StoredRecords>('bpbDeviceSettings');
        await chrome.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: { mapViewportHeight: 720 } });
        return bpbDeviceSettings.settings;
    });
    const effectiveHeightViewport = offPage.viewportSize();
    const mapResizeGeometry = await offPage.evaluate(() => {
        const coarse = matchMedia('(pointer: coarse)').matches;
        return {
            coarse,
            railHeight: coarse ? 44 : 16,
            targetSize: coarse ? 44 : 24,
        };
    });
    await offPage.setViewportSize({ width: 1200, height: 600 });
    await offPage.locator('#bpb-map-resize-handle').scrollIntoViewIfNeeded();
    const readEffectiveMapHeight = () => offPage.evaluate(() => {
        const map = (document.getElementById('bpb-map-viewport') as PageElement | null);
        const frame = map?.querySelector<PageElement>('iframe[src*="MasterMap.aspx"]');
        const handle = (document.getElementById('bpb-map-resize-handle') as PageElement | null);
        const mapRect = map?.getBoundingClientRect();
        const frameRect = frame?.getBoundingClientRect();
        const label = handle?.getAttribute('aria-label') || '';
        return mapRect && frameRect ? {
            viewportHeight: document.documentElement.clientHeight,
            wrapperHeight: Math.round(mapRect.height),
            contentHeight: Math.round(frameRect.height),
            labelledHeight: Number(/by (\d+) pixels high/.exec(label)?.[1]),
            inlineHeight: map?.style.height || '',
        } : null;
    });
    const shortPreferredHeight = await offPage.waitForFunction(expectedWrapperHeight => {
        const map = (document.getElementById('bpb-map-viewport') as PageElement | null);
        const frame = map?.querySelector<PageElement>('iframe[src*="MasterMap.aspx"]');
        const handle = (document.getElementById('bpb-map-resize-handle') as PageElement | null);
        const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
        const labelledHeight = Number(/by (\d+) pixels high/.exec(
            handle?.getAttribute('aria-label') || '')?.[1]);
        return map?.style.height === `${expectedWrapperHeight}px` && contentHeight > 0
            && labelledHeight === contentHeight ? {
                viewportHeight: document.documentElement.clientHeight,
                contentHeight,
                labelledHeight,
            } : false;
    }, 720 + mapResizeGeometry.railHeight, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue());
    await offPage.setViewportSize({ width: 1200, height: 1100 });
    const grownUntouchedHeight = await offPage.waitForFunction(() => {
        const frame = document.querySelector<PageElement>('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
        const handle = (document.getElementById('bpb-map-resize-handle') as PageElement | null);
        const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
        const labelledHeight = Number(/by (\d+) pixels high/.exec(
            handle?.getAttribute('aria-label') || '')?.[1]);
        return contentHeight === 720 && labelledHeight === contentHeight
            ? { contentHeight, labelledHeight } : false;
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue());
    await offPage.setViewportSize({ width: 1200, height: 600 });
    await offPage.waitForFunction((expected: number) => {
        const frame = document.querySelector<PageElement>('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
        return Math.round(frame?.getBoundingClientRect().height || 0) === expected;
    }, shortPreferredHeight.contentHeight, { timeout: 5000 });
    const effectiveMapHandle = offPage.locator('#bpb-map-resize-handle');
    await effectiveMapHandle.focus();
    await offPage.keyboard.press('ArrowUp');
    const firstUpHeight = await offPage.waitForFunction((previous: PageResult) => {
        const frame = document.querySelector<PageElement>('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
        const handle = (document.getElementById('bpb-map-resize-handle') as PageElement | null);
        const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
        const labelledHeight = Number(/by (\d+) pixels high/.exec(
            handle?.getAttribute('aria-label') || '')?.[1]);
        return contentHeight === previous - 10 && labelledHeight === contentHeight
            ? { contentHeight, labelledHeight } : false;
    }, shortPreferredHeight.contentHeight, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue());
    await offPage.keyboard.press('ArrowDown');
    const firstDownHeight = await offPage.waitForFunction((expected: number) => {
        const frame = document.querySelector<PageElement>('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
        const handle = (document.getElementById('bpb-map-resize-handle') as PageElement | null);
        const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
        const labelledHeight = Number(/by (\d+) pixels high/.exec(
            handle?.getAttribute('aria-label') || '')?.[1]);
        return contentHeight === expected && labelledHeight === contentHeight
            ? { contentHeight, labelledHeight } : false;
    }, shortPreferredHeight.contentHeight, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue());
    const effectiveHandleBox = await effectiveMapHandle.boundingBox();
    if (effectiveHandleBox) {
        const x = effectiveHandleBox.x + effectiveHandleBox.width / 2;
        const y = effectiveHandleBox.y + effectiveHandleBox.height / 2;
        await offPage.mouse.move(x, y);
        await offPage.mouse.down();
        await offPage.mouse.move(x, y - 1);
        await offPage.mouse.up();
    }
    const firstPointerHeight = await offPage.waitForFunction((previous: PageResult) => {
        const frame = document.querySelector<PageElement>('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
        const handle = (document.getElementById('bpb-map-resize-handle') as PageElement | null);
        const contentHeight = Math.round(frame?.getBoundingClientRect().height || 0);
        const labelledHeight = Number(/by (\d+) pixels high/.exec(
            handle?.getAttribute('aria-label') || '')?.[1]);
        return contentHeight === previous - 1 && labelledHeight === contentHeight
            ? { contentHeight, labelledHeight } : false;
    }, firstDownHeight.contentHeight, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue());
    let persistedEffectiveHeight: unknown;
    await waitForCondition(async () => {
        persistedEffectiveHeight = await effectiveHeightSettingsPage.evaluate(async () => {
            const { bpbDeviceSettings } = await chrome.storage.local.get<StoredRecords>('bpbDeviceSettings');
            return bpbDeviceSettings.settings.mapViewportHeight;
        });
        return persistedEffectiveHeight === firstPointerHeight.contentHeight;
    }, { description: 'the resized map height to persist', timeoutMs: 5000 }).catch(error => {
        error.message += `; expected ${firstPointerHeight.contentHeight}, current value: ${persistedEffectiveHeight}`;
        throw error;
    });
    await offPage.setViewportSize({ width: 1200, height: 1100 });
    const grownInteractedHeight = await offPage.waitForFunction((expected: number) => {
        const frame = document.querySelector<PageElement>('#bpb-map-viewport iframe[src*="MasterMap.aspx"]');
        return Math.round(frame?.getBoundingClientRect().height || 0) === expected
            ? expected : false;
    }, firstPointerHeight.contentHeight, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue());
    check(shortPreferredHeight.contentHeight
        === shortPreferredHeight.viewportHeight - 16 - mapResizeGeometry.railHeight
        && shortPreferredHeight.labelledHeight === shortPreferredHeight.contentHeight
        && grownUntouchedHeight.contentHeight === 720
        && firstUpHeight.contentHeight === shortPreferredHeight.contentHeight - 10
        && firstDownHeight.contentHeight === shortPreferredHeight.contentHeight
        && firstPointerHeight.contentHeight === firstDownHeight.contentHeight - 1
        && persistedEffectiveHeight === firstPointerHeight.contentHeight
        && grownInteractedHeight === firstPointerHeight.contentHeight,
    `the short-window map height diverged from visible geometry or preference semantics: ${JSON.stringify({
        shortPreferredHeight, grownUntouchedHeight, firstUpHeight, firstDownHeight,
        firstPointerHeight, persistedEffectiveHeight, grownInteractedHeight,
        final: await readEffectiveMapHeight(),
    })}`);
    await effectiveHeightSettingsPage.evaluate(async original => {
        await chrome.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch: { mapViewportHeight: original.mapViewportHeight } });
    }, originalHeightSettings);
    await effectiveHeightSettingsPage.close();
    if (effectiveHeightViewport) await offPage.setViewportSize(effectiveHeightViewport!);
    await offPage.waitForFunction(({ expected, railHeight }) => {
        const map = (document.getElementById('bpb-map-viewport') as PageElement | null);
        return map?.style.height === `${expected + railHeight}px`;
    }, {
        expected: originalHeightSettings.mapViewportHeight || 450,
        railHeight: mapResizeGeometry.railHeight,
    }, { timeout: 5000 });
    const previousExplorerViewport = offPage.viewportSize();
    await offPage.setViewportSize({ width: 900, height: 760 });
    // The compact header can make the chart shorter than the map column.
    // Bringing only the canvas into view no longer frames both surfaces.
    await offPage.locator('#bpb-route-explorer').evaluate(explorer => explorer.scrollIntoView({ block: 'start' }));
    await offPage.waitForFunction(() => {
        const explorer = (document.getElementById('bpb-route-explorer') as PageElement | null);
        const explorerRect = explorer?.getBoundingClientRect();
        const mapRect = (document.getElementById('bpb-map-viewport') as PageElement | null)?.getBoundingClientRect();
        const chartRect = explorer?.querySelector<PageElement>('canvas')?.getBoundingClientRect();
        const viewportWidth = document.documentElement.clientWidth;
        const viewportHeight = document.documentElement.clientHeight;
        return Boolean(explorerRect)
            && explorerRect!.left >= -1
            && explorerRect!.right <= viewportWidth + 1
            && (mapRect?.top as number) >= -1 && mapRect!.bottom <= viewportHeight + 1
            && (chartRect?.top as number) >= -1 && chartRect!.bottom <= viewportHeight + 1;
    }, null, { timeout: 5000 }).catch(() => null);
    const routeExplorerLayout: PageResult = await offPage.evaluate(() => {
        const explorer = (document.getElementById('bpb-route-explorer') as PageElement | null);
        const map = (document.getElementById('bpb-map-viewport') as PageElement | null);
        const mapFrame: PageResult = map?.querySelector<PageElement>('iframe[src*="MasterMap.aspx"]');
        const resizeHandle = (document.getElementById('bpb-map-resize-handle') as PageElement | null);
        const mapColumn = explorer?.querySelector<PageElement>('.bpb-route-explorer__map-column');
        const mapDetails = mapColumn?.querySelector<PageElement>('.bpb-route-explorer__map-details');
        const analysis = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
        const canvas = analysis?.querySelector<PageElement>('canvas');
        const units = analysis?.querySelector<PageElement>('#bpb-gpx-units');
        const routeStyle = analysis?.querySelector<PageElement>('.bpb-gpx-route-style-controls');
        const explorerRect = explorer?.getBoundingClientRect();
        const mapRect = map?.getBoundingClientRect();
        const mapFrameRect = mapFrame?.getBoundingClientRect();
        const resizeHandleRect = resizeHandle?.getBoundingClientRect();
        const resizeGripRect = resizeHandle?.querySelector<PageElement>('.bpb-map-resize-grip')
            ?.getBoundingClientRect();
        const nativeZoomLocalRect = (mapFrame?.contentDocument as Document | null | undefined)
            ?.querySelector<PageElement>('.leaflet-control-zoom')?.getBoundingClientRect();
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
            if (firstDetailsText.textContent!.trim()) break;
        }
        const detailsTextRange = firstDetailsText ? document.createRange() : null;
        detailsTextRange?.selectNodeContents(firstDetailsText!);
        const detailsTextRect = detailsTextRange?.getBoundingClientRect();
        const analysisRect = analysis?.getBoundingClientRect();
        const canvasRect = canvas?.getBoundingClientRect();
        const unitsRect = units?.getBoundingClientRect();
        const routeStyleRect = routeStyle?.getBoundingClientRect();
        const viewportHeight = document.documentElement.clientHeight;
        const viewportWidth = document.documentElement.clientWidth;
        const overflowDetails = [...document.querySelectorAll<PageElement>('body *')]
            .map(element => {
                const rect = element.getBoundingClientRect();
                return {
                    element: element.id
                        ? `#${element.id}`
                        : `${element.tagName.toLowerCase()}${element.classList.length
                            ? `.${[...element.classList].join('.')}`
                            : ''}`,
                    left: Math.round(rect.left * 10) / 10,
                    right: Math.round(rect.right * 10) / 10,
                    width: Math.round(rect.width * 10) / 10,
                    scrollWidth: element.scrollWidth,
                    clientWidth: element.clientWidth,
                };
            })
            .filter(item => item.right > viewportWidth + 1 || item.scrollWidth > item.clientWidth + 1)
            .sort((a, b) => Math.max(b.right - viewportWidth, b.scrollWidth - b.clientWidth)
                - Math.max(a.right - viewportWidth, a.scrollWidth - a.clientWidth))
            .slice(0, 12);
        return {
            viewport: {
                width: viewportWidth,
                height: viewportHeight,
            },
            display: explorer ? getComputedStyle(explorer!).display : null,
            layoutState: explorer?.dataset.layout || '',
            mapPosition: mapColumn ? getComputedStyle(mapColumn!).position : null,
            sideBySide: Boolean(mapRect && analysisRect) && mapRect!.right <= analysisRect!.left + 1,
            controlsInline: Boolean(unitsRect && routeStyleRect)
                && Math.abs(unitsRect!.top - routeStyleRect!.top) <= 1,
            explorerInsideViewport: Boolean(explorerRect)
                && explorerRect!.left >= -1
                && explorerRect!.right <= document.documentElement.clientWidth + 1,
            analysisInsideViewport: Boolean(analysisRect)
                && analysisRect!.left >= -1
                && analysisRect!.right <= document.documentElement.clientWidth + 1,
            explorerOverflow: Boolean(explorer) && explorer!.scrollWidth > explorer!.clientWidth,
            mapVisible: Boolean(mapRect) && mapRect!.top >= -1 && mapRect!.bottom <= viewportHeight + 1,
            mapBounds: mapRect ? { top: mapRect.top, bottom: mapRect.bottom } : null,
            mapResizeTarget: resizeHandleRect && mapFrameRect ? {
                width: resizeHandleRect.width,
                height: resizeHandleRect.height,
                railHeight: mapRect!.bottom - mapFrameRect.bottom,
                overlap: mapFrameRect.bottom - resizeHandleRect.top,
                rightAligned: Math.abs(resizeHandleRect.right - mapRect!.right) <= 1,
                bottomAligned: Math.abs(resizeHandleRect.bottom - mapRect!.bottom) <= 1,
                gripWidth: resizeGripRect?.width || 0,
                gripHeight: resizeGripRect?.height || 0,
                overlapsNativeZoom: nativeZoomRect ? !(
                    resizeHandleRect.right <= nativeZoomRect.left
                    || resizeHandleRect.left >= nativeZoomRect.right
                    || resizeHandleRect.bottom <= nativeZoomRect.top
                    || resizeHandleRect.top >= nativeZoomRect.bottom
                ) : null,
                background: getComputedStyle(resizeHandle!).backgroundColor,
                border: getComputedStyle(resizeHandle!).borderWidth,
                touchAction: getComputedStyle(resizeHandle!).touchAction,
            } : null,
            mapDetails: mapDetails && mapFrameRect && detailsTextRect ? {
                leadingBreak: mapDetails.firstChild?.nodeName === 'BR',
                text: firstDetailsText!.textContent!.trim(),
                textGap: detailsTextRect.top - mapFrameRect.bottom,
            } : null,
            chartVisible: Boolean(canvasRect) && canvasRect!.top >= -1 && canvasRect!.bottom <= viewportHeight + 1,
            fullScreenWithMap: Boolean(document.querySelector(
                '.bpb-route-explorer__map-details a[href*="BigMap.aspx"]'
            )),
            documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            documentOverflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            overflowDetails,
        };
    });
    check(routeExplorerLayout.viewport.width === 900
        && routeExplorerLayout.viewport.height === 760
        && routeExplorerLayout.display === 'flex'
        && routeExplorerLayout.layoutState === 'side'
        && routeExplorerLayout.mapPosition === 'sticky'
        && routeExplorerLayout.sideBySide
        && routeExplorerLayout.controlsInline
        && routeExplorerLayout.explorerInsideViewport
        && routeExplorerLayout.analysisInsideViewport
        && routeExplorerLayout.mapVisible
        && Math.abs(routeExplorerLayout.mapResizeTarget?.width - mapResizeGeometry.targetSize) <= 0.5
        && Math.abs(routeExplorerLayout.mapResizeTarget?.height - mapResizeGeometry.targetSize) <= 0.5
        && Math.abs(routeExplorerLayout.mapResizeTarget?.railHeight - mapResizeGeometry.railHeight) <= 0.5
        && Math.abs(routeExplorerLayout.mapResizeTarget?.overlap
            - (mapResizeGeometry.targetSize - mapResizeGeometry.railHeight)) <= 0.5
        && routeExplorerLayout.mapResizeTarget?.rightAligned
        && routeExplorerLayout.mapResizeTarget?.bottomAligned
        && routeExplorerLayout.mapResizeTarget?.gripWidth === 16
        && routeExplorerLayout.mapResizeTarget?.gripHeight === 16
        && routeExplorerLayout.mapResizeTarget?.overlapsNativeZoom === false
        && routeExplorerLayout.mapResizeTarget?.background === 'rgba(0, 0, 0, 0)'
        && routeExplorerLayout.mapResizeTarget?.border === '0px'
        && routeExplorerLayout.mapResizeTarget?.touchAction === 'none'
        && routeExplorerLayout.mapDetails?.leadingBreak === false
        && routeExplorerLayout.mapDetails?.text.startsWith('GPS Waypoints')
        && routeExplorerLayout.mapDetails?.textGap >= mapResizeGeometry.railHeight - 1
        && routeExplorerLayout.mapDetails?.textGap <= mapResizeGeometry.railHeight + 8
        && routeExplorerLayout.chartVisible
        && routeExplorerLayout.fullScreenWithMap,
    `the route explorer did not keep the map and active chart together at the MacBook-like viewport: ${JSON.stringify(routeExplorerLayout)}`);
    if (process.env.BPB_VERIFY_ROUTE_EXPLORER_SCREENSHOT) {
        await offPage.screenshot({ path: process.env.BPB_VERIFY_ROUTE_EXPLORER_SCREENSHOT });
    }
    const mapResizeHandle = offPage.locator('#bpb-map-resize-handle');
    await mapResizeHandle.focus();
    await offPage.keyboard.press('Shift+ArrowRight');
    const stackedExplorerLayout = await offPage.waitForFunction(() => {
        const explorer = (document.getElementById('bpb-route-explorer') as PageElement | null);
        const mapColumn = explorer?.querySelector<PageElement>('.bpb-route-explorer__map-column');
        const map = (document.getElementById('bpb-map-viewport') as PageElement | null);
        const analysis = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
        const mapRect = mapColumn?.getBoundingClientRect();
        const analysisRect = analysis?.getBoundingClientRect();
        if (explorer?.dataset.layout !== 'stacked' || !mapRect || !analysisRect) return false;
        return {
            mapWidth: map?.style.width || '',
            mapPosition: getComputedStyle(mapColumn!).position,
            analysisBelowMap: analysisRect.top >= mapRect.bottom - 1,
        };
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
    check(stackedExplorerLayout?.mapWidth === '500px'
        && stackedExplorerLayout.mapPosition === 'static'
        && stackedExplorerLayout.analysisBelowMap,
    `growing the map did not wrap the Analyzer below it: ${JSON.stringify(stackedExplorerLayout)}`);
    await offPage.keyboard.press('Shift+ArrowLeft');
    const restoredExplorerLayout = await offPage.waitForFunction(() => {
        const explorer = (document.getElementById('bpb-route-explorer') as PageElement | null);
        const mapColumn = explorer?.querySelector<PageElement>('.bpb-route-explorer__map-column');
        const map = (document.getElementById('bpb-map-viewport') as PageElement | null);
        const analysis = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
        const mapRect = mapColumn?.getBoundingClientRect();
        const analysisRect = analysis?.getBoundingClientRect();
        if (explorer?.dataset.layout !== 'side' || !mapRect || !analysisRect) return false;
        return {
            mapWidth: map?.style.width || '',
            mapPosition: getComputedStyle(mapColumn!).position,
            sideBySide: mapRect.right <= analysisRect.left + 1,
        };
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
    check(restoredExplorerLayout?.mapWidth === '450px'
        && restoredExplorerLayout.mapPosition === 'sticky'
        && restoredExplorerLayout.sideBySide,
    `shrinking the map did not restore the side-by-side Analyzer: ${JSON.stringify(restoredExplorerLayout)}`);
    if (previousExplorerViewport) await offPage.setViewportSize(previousExplorerViewport!);
    await offPage.locator('#bpb-gpx-copy-coordinates').click();
    const coordinateCopy = await offPage.waitForFunction(() => {
        const status = (document.getElementById('bpb-gpx-coordinate-status') as PageElement | null);
        const text = status?.textContent || '';
        if (!/^Copied:|^Copy unavailable\./.test(text)) return false;
        const fallback = document.querySelector<PageElement>('.bpb-gpx-coordinate-fallback');
        return {
            text,
            state: status?.dataset.state,
            fallbackVisible: fallback?.hidden === false,
            fallbackSelected: fallback?.hidden === false
                && document.activeElement === fallback
                && fallback.selectionStart === 0
                && fallback.selectionEnd === fallback.value.length
        };
    }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
    check(coordinateCopy?.state === 'success'
        || (coordinateCopy?.state === 'error' && coordinateCopy?.fallbackVisible && coordinateCopy?.fallbackSelected),
    `the analyzer coordinate copy gave neither confirmation nor a selected fallback: ${JSON.stringify(coordinateCopy)}`);
    const settleAnalyzerChart = () => coordinateCanvas.evaluate((canvas: HTMLCanvasElement) => {
        const chart: PageResult = globalThis.Chart?.getChart?.(canvas);
        if (!chart) return false;
        chart.stop();
        chart.update('none');
        return true;
    });
    if (process.env.BPB_VERIFY_ANALYZER_SCREENSHOT) {
        await coordinateCanvas.focus();
        await coordinateCanvas.press('ArrowRight');
        await settleAnalyzerChart();
        const sunToggle = offPage.locator('.bpb-sun-calculator__toggle');
        if (await sunToggle.getAttribute('aria-expanded') !== 'true') await sunToggle.click();
        await offPage.locator('#bpb-gpx-analysis').screenshot({
            path: process.env.BPB_VERIFY_ANALYZER_SCREENSHOT
        });
    }
    if (process.env.BPB_VERIFY_ANALYZER_NARROW_SCREENSHOT) {
        const previousViewport = offPage.viewportSize();
        await offPage.setViewportSize({ width: 390, height: previousViewport?.height || verificationViewport.height });
        await coordinateCanvas.focus();
        await coordinateCanvas.press('ArrowRight');
        await settleAnalyzerChart();
        const sunToggle = offPage.locator('.bpb-sun-calculator__toggle');
        if (await sunToggle.getAttribute('aria-expanded') !== 'true') await sunToggle.click();
        // Chart.js resizes its canvas a frame or more after the page does.
        await offPage.waitForFunction(() => {
            const panel = document.getElementById('bpb-gpx-analysis')!;
            return panel.querySelector('canvas')!.getBoundingClientRect().right <= panel.getBoundingClientRect().right;
        }, null, { timeout: 5000 }).catch(() => null);
        const narrowSunLayout = await offPage.evaluate(() => {
            const panel = (document.getElementById('bpb-gpx-analysis') as PageElement | null);
            const calculator = panel?.querySelector<PageElement>('.bpb-sun-calculator');
            const panelRect = panel?.getBoundingClientRect();
            const calculatorRect = calculator?.getBoundingClientRect();
            return {
                viewportWidth: document.documentElement.clientWidth,
                documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                panelOverflow: panel ? panel.scrollWidth > panel.clientWidth : true,
                calculatorInsidePanel: Boolean(panelRect && calculatorRect)
                    && calculatorRect!.left >= panelRect!.left - 1 && calculatorRect!.right <= panelRect!.right + 1,
            };
        });
        check(narrowSunLayout.viewportWidth === 390 && !narrowSunLayout.documentOverflow
            && !narrowSunLayout.panelOverflow && narrowSunLayout.calculatorInsidePanel,
        `the open GPX Sun calculator overflowed at a 390px page width: ${JSON.stringify(narrowSunLayout)}`);
        await offPage.locator('#bpb-gpx-analysis').screenshot({
            path: process.env.BPB_VERIFY_ANALYZER_NARROW_SCREENSHOT
        });
        if (previousViewport) await offPage.setViewportSize(previousViewport!);
    }
    if (extensionId) {
        const analyzerThemePage = await context.newPage();
        await analyzerThemePage.goto(`chrome-extension://${extensionId}/options/options.html`);
        await patchVerificationSettings(analyzerThemePage, { theme: 'dark' });
        await offPage.waitForFunction(() =>
            (document.getElementById('bpb-gpx-analysis') as PageElement | null)?.dataset.theme === 'dark',
        null, { timeout: 5000 });
        await coordinateCanvas.focus();
        await coordinateCanvas.press('ArrowRight');
        // The bridge attribute alone is not the rendered focus postcondition.
        // Keep the exact keyboard, width and palette requirements while waiting
        // for the current style, and report the final observed state on timeout.
        await waitForAnalyzerDarkFocus(coordinateCanvas, { timeoutMs: 5000 });
        if (process.env.BPB_VERIFY_ROUTE_EXPLORER_DARK_SCREENSHOT) {
            await offPage.locator('#bpb-map-resize-handle').focus();
            await offPage.locator('#bpb-route-explorer').screenshot({
                path: process.env.BPB_VERIFY_ROUTE_EXPLORER_DARK_SCREENSHOT,
            });
        }
        if (process.env.BPB_VERIFY_ANALYZER_DARK_SCREENSHOT) {
            await settleAnalyzerChart();
            const sunToggle = offPage.locator('.bpb-sun-calculator__toggle');
            if (await sunToggle.getAttribute('aria-expanded') !== 'true') await sunToggle.click();
            await offPage.locator('#bpb-gpx-analysis').screenshot({
                path: process.env.BPB_VERIFY_ANALYZER_DARK_SCREENSHOT
            });
        }
        await patchVerificationSettings(analyzerThemePage, { theme: 'system' });
        await analyzerThemePage.close();
    }
    check(off.visible === true,
        `with 3D disabled the toggle must remain visible, but display=${off.display} visible=${off.visible}`);
    check(off.disabled === false,
        `the disabled feature's toggle should still be actionable after the route parses: title=${JSON.stringify(off.title)}`);

    // Public bridge tags, a synthetic click, and direct embedding of the
    // web-accessible extension URL must all be inert. This runs in the host
    // page realm against the packaged extension, not against a bridge stub.
    const disabledForgeryBaseline = terrainProviderRequests.length;
    await offPage.evaluate(async (extensionIdValue: PageResult) => {
        const drained = new Promise<void>(resolve => {
            const receive = (event: MouseEvent) => {
                if ((event as PageResult).source !== window || (event as PageResult).data?.__bpbTerrainProbe !== 'drained') return;
                window.removeEventListener('message', receive as EventListener);
                resolve();
            };
            window.addEventListener('message', receive as EventListener);
        });
        (document.getElementById('bpb-terrain-toggle') as PageElement | null)?.click();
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
        // Reset the page coordinator's public pending flag after proving the
        // isolated bridge ignored the synthetic request; the next interaction
        // below must be a fresh real click.
        window.postMessage({
            __bpbTerrain: true,
            dir: 'toPage',
            type: 'consentResult',
            enabled: false,
        }, location.origin);
        window.postMessage({ __bpbTerrainProbe: 'drained' }, location.origin);
        await drained;
        const direct = document.createElement('iframe');
        direct.id = 'bpb-forged-terrain-frame';
        direct.src = `chrome-extension://${extensionIdValue}/terrain/terrain.html`;
        direct.addEventListener('load', () => {
            direct.contentWindow!.postMessage({
                __bpbTerrainFrame: true,
                dir: 'toFrame',
                type: 'init',
                activation: 'guessed',
                routeSegments: [[[48.7, -121.8], [48.71, -121.81]]],
                basemap: { name: 'Forged', tiles: ['https://tiles.maptoolkit.org/{z}/{x}/{y}.png'] },
            }, `chrome-extension://${extensionIdValue}`);
        }, { once: true });
        document.body.append(direct);
    }, extensionId);
    const disabledFrameElement = offPage.locator('#bpb-forged-terrain-frame');
    await disabledFrameElement.waitFor({ state: 'attached', timeout: 3000 });
    const disabledFrameBody = disabledFrameElement.contentFrame().locator('body');
    await disabledFrameBody.waitFor({ state: 'attached', timeout: 5000 });
    const disabledFrameGate = await disabledFrameBody.evaluate(async () => {
        const runtime = (globalThis.browser || globalThis.chrome)?.runtime;
        if (typeof runtime?.sendMessage !== 'function') return { runtimeAvailable: false };
        const rejected = await runtime.sendMessage({
            type: 'TERRAIN_ACTIVATION_CONSUME',
            action: 'init',
            token: 'guessed-disabled-frame',
        });
        return { runtimeAvailable: true, rejected };
    });
    const disabledForgery = await offPage.evaluate(() => ({
        consent: !!(document.getElementById('bpb-terrain-consent') as PageElement | null),
        bridgeFrames: document.querySelectorAll<PageElement>('#bpb-terrain-frame').length,
    }));
    const disabledDirectMap = await offPage.locator('#bpb-forged-terrain-frame')
        .contentFrame().locator('#bpb-terrain-map').count().catch(() => -1);
    check((disabledFrameGate.runtimeAvailable === false || disabledFrameGate.rejected?.ok === false)
        && !disabledForgery.consent && disabledForgery.bridgeFrames === 0
        && disabledDirectMap === 0
        && terrainProviderRequests.length === disabledForgeryBaseline,
    `disabled host forgeries started terrain work: ${JSON.stringify({
        disabledForgery,
        disabledDirectMap,
        requests: terrainProviderRequests.slice(disabledForgeryBaseline),
    })}`);
    await offPage.locator('#bpb-forged-terrain-frame').evaluate(frame => frame.remove());

    await offPage.locator('#bpb-terrain-toggle').click();
    const consent = await offPage.locator('#bpb-terrain-consent').waitFor({ state: 'visible', timeout: 5000 })
        .then(async () => offPage.evaluate(() => {
            const dialog = document.querySelector<PageElement>('#bpb-terrain-consent [role="dialog"]');
            return {
                text: dialog?.textContent || '',
                modal: dialog?.getAttribute('aria-modal'),
                links: Array.from(dialog?.querySelectorAll<PageElement>('a') || [], link => link.href)
            };
        })).catch(() => null);
    check(consent?.modal === 'true', `the first-use 3D confirmation did not render as a modal: ${JSON.stringify(consent)}`);
    check(/Mapterhorn/.test(consent?.text || '') && /Maptoolkit/.test(consent?.text || ''),
        `the first-use confirmation did not name both providers: ${JSON.stringify(consent)}`);
    check(consent?.links.some(link => link === 'https://mapterhorn.com/privacy-policy/')
        && consent?.links.some(link => link === 'https://www.maptoolkit.org/privacy'),
    `the first-use confirmation is missing provider privacy links: ${JSON.stringify(consent)}`);
    await offPage.locator('.bpb-terrain-consent-secondary').click();
    check(await offPage.locator('#bpb-terrain-consent').count() === 0,
        'declining the first-use confirmation did not close it');

    // Re-open and accept through a real protocol-driven pointer event. HTTPS
    // is intercepted so this verifies the privileged setting write and
    // continuation without contacting any tile provider.
    await context.route('https://**', route => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.hostname === 'www.peakbagger.com' && requestUrl.port === String(port)) {
            return route.continue();
        }
        return route.abort();
    });
    await offPage.locator('#bpb-terrain-toggle').click();
    await offPage.locator('#bpb-terrain-consent').waitFor({ state: 'visible', timeout: 5000 });
    await offPage.locator('.bpb-terrain-consent-primary').click();
    await offPage.locator('#bpb-terrain-consent').waitFor({ state: 'detached', timeout: 5000 });
    if (extensionId) {
        const consentCheckPage = await context.newPage();
        await consentCheckPage.goto(`chrome-extension://${extensionId}/options/options.html`);
        const enabledByConsent = await consentCheckPage.evaluate(async () =>
            ((await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings as Record<string, unknown> | undefined)?.enable3dMap === true);
        check(enabledByConsent, 'trusted confirmation did not persist enable3dMap');
        await consentCheckPage.close();
    }
    await offPage.close();
    // --- 3D on: the toggle appears and enables once the route parses ---------
    if (extensionId) {
        const optionsPage = await context.newPage();
        await optionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
        await optionsPage.evaluate(async () => {
            const current = (await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings || {};
            await chrome.storage.sync.set({ bpbSettings: { ...current, enable3dMap: true } });
        });
        await optionsPage.close();

        const onPage = await openAscent();
        const on = await readToggle(onPage);
        check(on.visible === true, `with 3D enabled the toggle must be visible (display=${on.display})`);
        check(on.disabled === false,
            `the toggle should enable once the route parses, but stayed greyed: title=${JSON.stringify(on.title)}`);
        const enabledForgeryBaseline = terrainProviderRequests.length;
        await onPage.evaluate(async (extensionIdValue: PageResult) => {
            const drained = new Promise<void>(resolve => {
                const receive = (event: MouseEvent) => {
                    if ((event as PageResult).source !== window || (event as PageResult).data?.__bpbTerrainProbe !== 'drained') return;
                    window.removeEventListener('message', receive as EventListener);
                    resolve();
                };
                window.addEventListener('message', receive as EventListener);
            });
            (document.getElementById('bpb-terrain-toggle') as PageElement | null)?.click();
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
            await drained;
            const direct = document.createElement('iframe');
            direct.id = 'bpb-forged-terrain-frame';
            direct.src = `chrome-extension://${extensionIdValue}/terrain/terrain.html`;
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
                }, `chrome-extension://${extensionIdValue}`);
            }, { once: true });
            document.body.append(direct);
        }, extensionId);
        await onPage.locator('#bpb-forged-terrain-frame').waitFor({ state: 'attached', timeout: 3000 });
        await onPage.waitForFunction(() => window.__bpbForgedTerrainReady === true, null, { timeout: 5000 });
        const directFrameElement = onPage.locator('#bpb-forged-terrain-frame');
        const directFrame: PageResult = await (await directFrameElement.elementHandle()).contentFrame();
        await directFrame.evaluate(() => {
            const api = (globalThis.browser || globalThis.chrome).runtime;
            const original = api.sendMessage.bind(api);
            globalThis.__bpbForgedAuthorization = new Promise(resolve => {
                api.sendMessage = (message: PageResult, ...rest: PageResult[]) => {
                    const response = (original as PageResult)(message, ...rest);
                    if (message?.type === 'TERRAIN_ACTIVATION_CONSUME') {
                        Promise.resolve(response).then(reply => {
                            api.sendMessage = original;
                            resolve(reply);
                        }, () => {
                            api.sendMessage = original;
                            resolve(null);
                        });
                    }
                    return response;
                };
            });
        });
        await onPage.evaluate((extensionIdValue: string) => {
            const direct = (document.getElementById('bpb-forged-terrain-frame') as PageElement | null);
            direct!.contentWindow.postMessage({
                __bpbTerrainFrame: true,
                dir: 'toFrame',
                type: 'init',
                activation: 'guessed-after-ready',
                routeSegments: [[[48.7, -121.8], [48.71, -121.81]]],
            }, `chrome-extension://${extensionIdValue}`);
        }, extensionId);
        const directAuthorization: PageResult = await directFrame.evaluate(() => globalThis.__bpbForgedAuthorization);
        const enabledForgery = await onPage.evaluate(() => ({
            consent: !!(document.getElementById('bpb-terrain-consent') as PageElement | null),
            bridgeFrames: document.querySelectorAll<PageElement>('#bpb-terrain-frame').length,
        }));
        const enabledDirectMap = await directFrame.locator('#bpb-terrain-map').count().catch(() => -1);
        check(directAuthorization?.ok === false
            && !enabledForgery.consent && enabledForgery.bridgeFrames === 0
            && enabledDirectMap === 0
            && terrainProviderRequests.length === enabledForgeryBaseline,
        `enabled host forgeries started terrain work: ${JSON.stringify({
            enabledForgery,
            enabledDirectMap,
            requests: terrainProviderRequests.slice(enabledForgeryBaseline),
        })}`);
        await onPage.close();

        const bigMapPage = await context.newPage();
        const bigMapErrors: string[] = [];
        bigMapPage.on('pageerror', error => bigMapErrors.push(String(error)));
        const bigMapCdp = await context.newCDPSession(bigMapPage);
        await bigMapCdp.send('Runtime.enable');
        bigMapCdp.on('Runtime.exceptionThrown', event => {
            bigMapErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text || 'unknown exception');
        });
        await bigMapPage.goto(`https://www.peakbagger.com:${port}/map/BigMap.aspx?t=A&d=2296`, { waitUntil: 'load' });
        const bigMapToggle = await bigMapPage.waitForFunction(() => {
            const button = (document.getElementById('bpb-terrain-toggle') as PageElement | null);
            if (!button) return false;
            const rect = button.getBoundingClientRect();
            const state = {
                visible: rect.width > 0 && rect.height > 0,
                disabled: button.disabled,
                display: getComputedStyle(button!).display
            };
            return state.visible && !state.disabled ? state : false;
        }, null, { timeout: 10000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        const bigMapState = await bigMapPage.evaluate(() => {
            const iframe = (document.getElementById('if') as PageElement | null);
            return {
                url: location.href,
                // Bundle readiness is proven by the toggle (checked below); no
                // module publishes a global anymore.
                mountExists: !!(document.getElementById('bpb-map-viewport') as PageElement | null),
                iframeMapReady: !!iframe?.contentWindow?.mapsPlaceholder,
                iframeLeafletReady: !!iframe?.contentWindow?.L,
                stylesheets: [...document.styleSheets].map(sheet => sheet.href)
            };
        });
        check(bigMapToggle?.visible === true,
            `with 3D enabled the BigMap toggle must be visible (toggle=${JSON.stringify(bigMapToggle)}, page=${JSON.stringify(bigMapState)}, errors=${JSON.stringify(bigMapErrors)})`);
        check(bigMapToggle?.disabled === false,
            `the BigMap toggle should enable once its native route is ready (state=${JSON.stringify(bigMapToggle)})`);
        // Native links use both /Map and /map. A case-sensitive manifest
        // mismatch used to inject 3D while silently omitting both overlay owners.
        for (const pathname of ['/Map/BigMap.aspx', '/map/BigMap.aspx']) for (const group of ['rc', 'rt']) {
            await bigMapPage.goto(`https://www.peakbagger.com:${port}${pathname}?t=G&d=2096&c=40786&gt=${group}`);
            const overlay = bigMapPage.locator('.bpb-layers-trigger');
            const visible = await overlay.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false);
            check(visible, `route group ${pathname}/${group} must show its overlay control`);
            if (visible) {
                await overlay.click();
                check(await bigMapPage.locator('.bpb-layers-panel').isVisible(), `route group ${pathname}/${group} must open overlays`);
            }
        }
        await bigMapPage.close();

        const peakBigMapPage = await context.newPage();
        const peakBigMapErrors: string[] = [];
        peakBigMapPage.on('pageerror', error => peakBigMapErrors.push(String(error)));
        await peakBigMapPage.goto(
            `https://www.peakbagger.com:${port}/map/BigMap.aspx?cy=48.83115&cx=-121.60214&z=14&t=P&d=2829&c=0&hj=300&cyn=0`,
            { waitUntil: 'load' }
        );
        const peakBigMapToggle = await peakBigMapPage.locator('#bpb-terrain-toggle')
            .waitFor({ state: 'visible', timeout: 10000 })
            .then(async () => peakBigMapPage.locator('#bpb-terrain-toggle').isEnabled())
            .catch(() => false);
        check(peakBigMapToggle,
            `the Full Screen peak map must show an enabled 3D toggle (errors=${JSON.stringify(peakBigMapErrors)})`);
        await peakBigMapPage.evaluate(() => {
            window.__bpbPeakBigMapTerrainInit = null;
            window.addEventListener('message', event => {
                const data = event.data;
                if (event.source === window && data?.__bpbTerrain === true
                    && data.dir === 'toCS' && data.type === 'init') {
                    window.__bpbPeakBigMapTerrainInit = data;
                }
            });
        });
        const { value: peakBigMapInit, created: peakBigMapFrameCreated } = await observeTerrainFrameCreation(
            peakBigMapPage, `chrome-extension://${extensionId}/terrain/terrain.html`, async () => {
                await peakBigMapPage.locator('#bpb-terrain-toggle').click();
                return peakBigMapPage.waitForFunction(
                    () => window.__bpbPeakBigMapTerrainInit, null, { timeout: 5000 }
                ).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
            });
        check(JSON.stringify(peakBigMapInit?.focus) === JSON.stringify([48.83115, -121.60214])
            && peakBigMapInit?.focusZoom === 13
            && peakBigMapInit?.focusPeak?.id === 2829
            && peakBigMapInit?.focusPeak?.name === 'Mount Shuksan'
            && peakBigMapInit?.focusPeak?.state === 'unclimbed'
            && !Object.hasOwn(peakBigMapInit || {}, 'routeSegments'),
        `the Full Screen peak map did not start a route-free summit view (init=${JSON.stringify(peakBigMapInit)})`);
        check(peakBigMapFrameCreated,
            'the Full Screen peak map did not create the extension-owned terrain frame');
        await peakBigMapPage.close();

        const peakPage = await context.newPage();
        const peakErrors: string[] = [];
        peakPage.on('pageerror', error => peakErrors.push(String(error)));
        await peakPage.goto(`https://www.peakbagger.com:${port}/Peak.aspx?pid=2829`, { waitUntil: 'load' });
        const peakSunPlacement = await peakPage.waitForFunction(readPeakSunPlacement).then((handle: JSHandle) => handle.jsonValue());
        assertPeakMapLinks(await peakPage.evaluate(readPeakMapLinks));
        const peakState = await peakPage.waitForFunction(() => {
            const button = (document.getElementById('bpb-terrain-toggle') as PageElement | null);
            const mount = (document.getElementById('bpb-map-viewport') as PageElement | null);
            const iframe = (document.getElementById('Gmap') as PageElement | null);
            const sun = document.querySelector<PageElement>('.bpb-sun-calculator');
            if (!button || !mount || !iframe || !sun?.matches('[data-bpb-peak-card="sun"]')) return false;
            const rect = button.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && !button.disabled ? {
                text: button.textContent,
                mountClass: mount.className,
                mountHeight: mount.getBoundingClientRect().height,
                nativeMapHeight: iframe.getBoundingClientRect().height,
                resizeHandle: Boolean(mount.querySelector<PageElement>('#bpb-map-resize-handle')),
                iframePreserved: iframe.parentElement === mount,
                sunDateInput: Boolean(sun.querySelector<PageElement>('input[type="date"]')),
                sunExpanded: sun.querySelector<PageElement>('.bpb-sun-calculator__panel')?.hidden === false,
                sunSummary: sun.querySelector<PageElement>('.bpb-sun-calculator__direction')?.textContent || '',
                sunStyled: getComputedStyle(sun!).getPropertyValue('--bpb-sun-bg').trim() !== '',
                sunMockHierarchy: Boolean(
                    sun.querySelector<PageElement>('.bpb-sun-calculator__icon')
                    && /^Sun \d+° [NSEW]{1,3}$/.test(sun.querySelector<PageElement>('.bpb-sun-calculator__direction')?.textContent || '')
                    && /^\d+° (?:above|below) horizon$/.test(sun.querySelector<PageElement>('.bpb-sun-calculator__elevation')?.textContent || '')
                    && /Moon \d+° [NSEW]{1,3}/.test(sun.querySelector<PageElement>('.bpb-sun-calculator__moon')?.textContent || '')
                    && /(?:above|below) horizon/.test(sun.querySelector<PageElement>('.bpb-sun-calculator__moon')?.textContent || '')
                    && /(?:New Moon|Waxing|First Quarter|Full Moon|Waning|Last Quarter)/
                        .test(sun.querySelector<PageElement>('.bpb-sun-calculator__moon')?.textContent || '')
                    && /\d+% lit/.test(sun.querySelector<PageElement>('.bpb-sun-calculator__moon')?.textContent || '')
                    && /^[0-7]$/.test(sun.dataset.moonPhase || '')
                    && sun.querySelector<PageElement>('.bpb-sun-calculator__moon-icon path')?.getAttribute('d')
                    && sun.querySelector<PageElement>('.bpb-sun-calculator__moon-marker')?.hidden === false
                    && /^rotate\(/.test(sun.querySelector<PageElement>('.bpb-sun-calculator__moon-marker')?.style.transform || '')
                    && sun.querySelector<PageElement>('.bpb-sun-calculator__moon-visibility-range')?.hasAttribute('hidden') === false
                    && / A 19 19 /.test(sun.querySelector<PageElement>('.bpb-sun-calculator__moon-visibility-path')
                        ?.getAttribute('d') || '')
                    && sun.querySelector<PageElement>('.bpb-sun-calculator__daylight--main')?.hidden === false
                ),
                // The MAIN-world coordinator bundle self-contains basemap,
                // peak-markers, and schema via ES imports, so its toggle existing
                // (this state being truthy) proves those loaded. The isolated
                // theme bundle is confirmed separately by the theme attribute.
                isolatedWorldReady: document.documentElement.getAttribute('data-bpb-theme') !== null,
                planningLinks: Array.from(document.querySelectorAll<PageElement>('#bpb-peak-links a'), link => ({
                    label: link.textContent, href: link.href, rel: link.rel, target: link.target,
                }))
            } : false;
        }, null, { timeout: 10000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
        check(peakState?.text === '3D',
            `the Peak page must show an enabled 3D toggle (state=${JSON.stringify(peakState)}, errors=${JSON.stringify(peakErrors)})`);
        check(peakState?.mountClass === 'bpb-terrain-mount-peak' && peakState?.iframePreserved === true,
            `the Peak map wrapper must preserve the native iframe (state=${JSON.stringify(peakState)})`);
        check(peakState?.nativeMapHeight === 425 && peakState?.mountHeight === 441 && peakState?.resizeHandle,
            `the Peak map must preserve 425px of native content and add its resize rail (state=${JSON.stringify(peakState)})`);
        check(peakSunPlacement && peakState?.sunDateInput && peakState?.sunExpanded
            && /°/.test(peakState?.sunSummary || '') && peakState?.sunStyled
            && peakState?.sunMockHierarchy,
        `the packaged Peak Sun calculator is missing, misplaced, unstyled, or lacks its date input (state=${JSON.stringify(peakState)})`);
        check(peakState?.isolatedWorldReady,
            `the Peak isolated-world theme bundle did not initialize (state=${JSON.stringify(peakState)})`);
        check(peakState?.planningLinks?.length === 5
            && peakState.planningLinks[0].label === 'Windy summit forecast'
            && peakState.planningLinks[1].label === 'Copernicus satellite imagery'
            && peakState.planningLinks[2].label === 'AirNow fire & smoke'
            && peakState.planningLinks[3].label === 'CascadeClimbers search'
            && peakState.planningLinks[3].href === 'https://cascadeclimbers.com/forum/app/?do=search&q=Mount+Shuksan'
            && peakState.planningLinks[4].label === 'Avalanche forecasts — Avalanche.org'
            && peakState.planningLinks[4].href === 'https://avalanche.org/'
            && peakState.planningLinks.every((link: PageResult) => link.rel === 'noopener noreferrer' && link.target === '_blank'),
        `the packaged Peak planning links are missing or unsafe (state=${JSON.stringify(peakState?.planningLinks)})`);
        const peakSunToggle = peakPage.locator('.bpb-sun-calculator__toggle');
        if (await peakSunToggle.getAttribute('aria-expanded') !== 'true') await peakSunToggle.click();
        const peakSunTarget = await peakPage.locator('.bpb-sun-calculator__time').evaluate(slider => ({
            height: slider.getBoundingClientRect().height,
            valueText: slider.getAttribute('aria-valuetext') || '',
            horizon: slider.closest<PageElement>('.bpb-sun-calculator')?.dataset.horizon || '',
            elevation: slider.closest<PageElement>('.bpb-sun-calculator')
                ?.querySelector<PageElement>('.bpb-sun-calculator__elevation')?.textContent || '',
            chevronTransform: getComputedStyle(slider.closest<PageElement>('.bpb-sun-calculator')?.querySelector<PageElement>('.bpb-sun-calculator__chevron') as Element).transform,
        }));
        check(peakSunTarget.height >= 44 && /\d.*:\d/.test(peakSunTarget.valueText)
            && /^(above|below)$/.test(peakSunTarget.horizon)
            && peakSunTarget.elevation.includes(peakSunTarget.horizon)
            && peakSunTarget.chevronTransform !== 'none',
        `the packaged Peak Sun slider lacks clock semantics or target geometry: ${JSON.stringify(peakSunTarget)}`);
        if (process.env.BPB_VERIFY_PEAK_SCREENSHOT) {
            await peakPage.screenshot({ path: process.env.BPB_VERIFY_PEAK_SCREENSHOT, fullPage: true });
        }
        if (process.env.BPB_VERIFY_PEAK_NARROW_SCREENSHOT) {
            const previousViewport = peakPage.viewportSize();
            await peakPage.setViewportSize({ width: 390, height: previousViewport?.height || 760 });
            const narrowPeakSun = await peakPage.evaluate(() => {
                const calculator = document.querySelector<PageElement>('.bpb-sun-calculator');
                const rect = calculator?.getBoundingClientRect();
                return {
                    viewportWidth: document.documentElement.clientWidth,
                    insideViewport: Boolean(rect) && rect!.left >= -1
                        && rect!.right <= document.documentElement.clientWidth + 1,
                    calculatorOverflow: calculator ? calculator.scrollWidth > calculator.clientWidth : true,
                };
            });
            check(narrowPeakSun.viewportWidth === 390 && narrowPeakSun.insideViewport
                && !narrowPeakSun.calculatorOverflow,
            `the open Peak Sun calculator overflowed at a 390px page width: ${JSON.stringify(narrowPeakSun)}`);
            await peakPage.locator('.bpb-sun-calculator').screenshot({
                path: process.env.BPB_VERIFY_PEAK_NARROW_SCREENSHOT,
            });
            if (previousViewport) await peakPage.setViewportSize(previousViewport!);
        }
        await peakPage.evaluate(() => {
            window.__bpbPeakTerrainInit = null;
            window.addEventListener('message', event => {
                const data = event.data;
                if (event.source === window && data?.__bpbTerrain === true
                    && data.dir === 'toCS' && data.type === 'init') {
                    window.__bpbPeakTerrainInit = data;
                }
            });
        });
        const { value: peakInit, created: peakFrameCreated } = await observeTerrainFrameCreation(
            peakPage, `chrome-extension://${extensionId}/terrain/terrain.html`, async () => {
                await peakPage.locator('#bpb-terrain-toggle').focus();
                await peakPage.keyboard.press('Enter');
                return peakPage.waitForFunction(() => window.__bpbPeakTerrainInit, null, { timeout: 5000 })
                    .then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
            });
        check(JSON.stringify(peakInit?.focus) === JSON.stringify([48.83115, -121.60214])
            && peakInit?.focusZoom === 13
            && peakInit?.focusPeak?.id === 2829
            && peakInit?.focusPeak?.name === 'Mount Shuksan'
            && !Object.hasOwn(peakInit || {}, 'routeSegments'),
        `the real Peak-page click did not start a route-free summit view (init=${JSON.stringify(peakInit)})`);
        check(peakFrameCreated, 'the isolated terrain bridge did not create a frame for the Peak-page summit view');
        await peakPage.close();
    }

    // Real worker routes and Git Data client; all GitHub traffic stays synthetic.
    {
        const manager = await context.newPage();
        await manager.goto(`chrome-extension://${extensionId}/options/options.html`);
        const saved = await manager.evaluate(async () => {
            const keys = ['bpbIgnoredClimbers', 'bpbIgnoredSyncState', 'bpbFavoriteClimbers', 'bpbFavoritesSyncState'];
            const previous = await chrome.storage.local.get<StoredRecords>(keys);
            await chrome.storage.local.remove('bpbIgnoredSyncState');
            await chrome.storage.local.set({
                bpbIgnoredClimbers: { schemaVersion: 1, revision: 1, entries: [{ cid: 900002, name: 'Device climber', addedAt: 1 }] },
                bpbFavoriteClimbers: { schemaVersion: 1, entries: [{ cid: 900031, name: 'Device favorite', addedAt: 1, source: 'manual' }] },
            });
            return { keys, previous };
        });
        await worker.evaluate(() => {
            const entry = (cid: number) => ({ cid, name: `Example ${cid}`, addedAt: 1 });
            const backup = (entries: object[]) => JSON.stringify({ kind: 'better-peakbagger-ignored-climbers', schemaVersion: 1,
                exportedAt: '2026-10-01T12:00:00.000Z', entries });
            const mock: PageResult = (globalThis as PageResult).__bpbIgnoredGithub = { head: 0, proposals: new Map(), commits: new Map(), writes: 0, race: false,
                files: { 'ignored-climbers.json': backup([entry(900003)]), 'unrelated.txt': 'preserve this file',
                    'favorite-climbers.json': JSON.stringify({ schemaVersion: 1, entries: [{ ...entry(900032), source: 'buddy' }] }) }, backup, entry };
            globalThis.__bpbIgnoredOriginalFetch = globalThis.fetch;
            mock.contains = chrome.permissions.contains;
            chrome.permissions.contains = (async (details: chrome.permissions.Permissions) =>
                details.origins?.length === 2 && details.origins.includes('https://github.com/*')
                    && details.origins.includes('https://api.github.com/*')
                    ? true : mock.contains.call(chrome.permissions, details)) as typeof chrome.permissions.contains;
            globalThis.fetch = async (raw, init = {}) => {
                const url = new URL(String(raw));
                if (url.hostname !== 'api.github.com') return globalThis.__bpbIgnoredOriginalFetch(raw, init);
                const method = init.method || 'GET', endpoint = url.pathname.replace('/repos/fixture/backup', '');
                const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
                if (method === 'GET' && endpoint === '') return reply({ default_branch: 'main', permissions: { push: true } });
                if (method === 'GET' && endpoint === '/git/ref/heads/main') return reply({ object: { sha: `C${mock.head}` } });
                if (method === 'GET' && endpoint.startsWith('/git/commits/')) return reply({ tree: { sha: `T${mock.head}` } });
                if (method === 'GET' && endpoint.startsWith('/git/trees/')) return reply({ tree: Object.entries(mock.files).map(([path, text]) =>
                    ({ path, type: 'blob', mode: '100644', sha: `B:${path}`, size: new TextEncoder().encode(text as string).length })) });
                if (method === 'GET' && endpoint.startsWith('/git/blobs/')) {
                    const text = mock.files[decodeURIComponent(endpoint.slice('/git/blobs/B:'.length))];
                    return (init.headers as PageResult)?.Accept?.includes('raw') || (init.headers as PageResult)?.accept?.includes('raw')
                        ? new Response(text, { status: 200 }) : reply({ encoding: 'base64', content: btoa(text) });
                }
                const body = init.body ? JSON.parse(init.body as string) : {};
                if (method === 'POST' && endpoint === '/git/trees') {
                    const sha = `proposal${mock.proposals.size}`; mock.proposals.set(sha, body.tree); return reply({ sha }, 201);
                }
                if (method === 'POST' && endpoint === '/git/commits') {
                    const sha = `commit${mock.commits.size}`; mock.commits.set(sha, body.tree); return reply({ sha }, 201);
                }
                if (method === 'PATCH' && endpoint === '/git/refs/heads/main') {
                    if (mock.race) {
                        mock.race = false; const entries = JSON.parse(mock.files['ignored-climbers.json']).entries;
                        mock.files['ignored-climbers.json'] = backup([...entries, entry(900005)]); mock.head++;
                        return reply({ message: 'Update is not a fast forward' }, 422);
                    }
                    if (body.force !== false) throw new Error('mock refuses a forced ref update');
                    for (const file of mock.proposals.get(mock.commits.get(body.sha))) mock.files[file.path] = file.content;
                    mock.head++; mock.writes++; return reply({ object: { sha: body.sha } });
                }
                throw new Error(`Unexpected synthetic GitHub request: ${method} ${endpoint}`);
            };
        });
        const send = (message: object) => manager.evaluate(value => chrome.runtime.sendMessage({ type: 'GITHUB_IGNORED_LIST', ...value }), message);
        const shared = (message: object) => manager.evaluate(value => chrome.runtime.sendMessage({ type: 'GITHUB_CLIMBER_LISTS', ...value }), message);
        try {
            const prepared = await send({ action: 'setup' });
            check(prepared.ok && prepared.preview?.mergeCount === 2, `real worker sync setup failed: ${JSON.stringify(prepared)}`);
            const confirmed = await send({ action: 'confirm', reviewId: prepared.preview?.id, mode: 'merge' });
            check(confirmed.ok && confirmed.state?.enabled && confirmed.list?.entries.length === 2,
                `real worker sync confirmation failed: ${JSON.stringify(confirmed)}`);
            await manager.evaluate(() => chrome.runtime.sendMessage({ type: 'IGNORED_MUTATE', mutation: { kind: 'remove', cid: 900002 } }));
            await worker.evaluate(() => { const mock: PageResult = globalThis.__bpbIgnoredGithub;
                mock.files['ignored-climbers.json'] = mock.backup([...JSON.parse(mock.files['ignored-climbers.json']).entries, mock.entry(900004)]); mock.head++; });
            const synced = await send({ action: 'sync' });
            check(synced.ok && JSON.stringify(synced.list.entries.map((entry: { cid: number }) => entry.cid).sort()) === '[900003,900004]',
                `real worker did not merge remote additions and local deletions: ${JSON.stringify(synced)}`);
            await manager.evaluate(() => chrome.runtime.sendMessage({ type: 'IGNORED_MUTATE', mutation: { kind: 'add', entry: { cid: 900006, name: 'New local', addedAt: 1 } } }));
            await worker.evaluate(() => { globalThis.__bpbIgnoredGithub.race = true; });
            const raced = await send({ action: 'sync' });
            const remote = await worker.evaluate(() => globalThis.__bpbIgnoredGithub.files);
            check(raced.ok && JSON.stringify(JSON.parse(remote['ignored-climbers.json']).entries.map((entry: { cid: number }) => entry.cid).sort()) === '[900003,900004,900005,900006]'
                && remote['unrelated.txt'] === 'preserve this file', `real worker ref retry lost membership or unrelated files: ${JSON.stringify(raced)}`);
            const enabled = await shared({ action: 'enable' });
            check(enabled.ok && enabled.favorites === true && enabled.ignored === true, 'shared sync did not enable both lists');
            await shared({ list: 'favorites', action: 'sync' });
            const readFavoriteIds = () => manager.evaluate(async () => {
                const { bpbFavoriteClimbers } = await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers');
                return bpbFavoriteClimbers.entries.map(entry => entry.cid).sort();
            });
            check(JSON.stringify(await readFavoriteIds()) === '[900031,900032]', 'worker did not apply the remote favorite locally');
            const firstUpload = await worker.evaluate(() => JSON.parse(globalThis.__bpbIgnoredGithub.files['favorite-climbers.json']).entries);
            check(JSON.stringify(firstUpload.map((entry: { cid: number }) => entry.cid).sort()) === '[900031,900032]', 'worker omitted the local favorite from GitHub');
            await worker.evaluate(() => {
                const mock: PageResult = globalThis.__bpbIgnoredGithub;
                const remote = JSON.parse(mock.files['favorite-climbers.json']);
                remote.entries = remote.entries.filter((entry: { cid: number }) => entry.cid !== 900031);
                mock.files['favorite-climbers.json'] = JSON.stringify(remote);
                mock.head++;
            });
            await shared({ list: 'favorites', action: 'sync' });
            check(JSON.stringify(await readFavoriteIds()) === '[900032]', 'remote favorite deletion did not reach this device');
        } finally {
            await shared({ action: 'disable' });
            await worker.evaluate(() => {
                chrome.permissions.contains = globalThis.__bpbIgnoredGithub.contains;
                globalThis.fetch = globalThis.__bpbIgnoredOriginalFetch;
                delete (globalThis as PageResult).__bpbIgnoredGithub;
                delete (globalThis as PageResult).__bpbIgnoredOriginalFetch;
            });
            await manager.evaluate(async value => { await chrome.storage.local.remove(value.keys); await chrome.storage.local.set(value.previous); }, saved);
            await manager.close();
        }
    }

    // --- Ascent-list filter and in-place sort -------------------------------
    {
        const manager = await context.newPage();
        await manager.goto(`chrome-extension://${extensionId}/options/favorites.html`);
        const saved = await manager.evaluate(async () => {
            const keys = ['bpbIgnoredClimbers', 'bpbPeakReportFilter', 'bpbFavoriteClimbers', 'bpbBuddyCache'];
            const local = await chrome.storage.local.get<StoredRecords>(keys);
            const sync = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
            await chrome.storage.sync.set({ bpbSettings: { ...sync.bpbSettings, favoritesSource: 'custom' } });
            await chrome.storage.local.set({
                bpbIgnoredClimbers: { schemaVersion: 1, revision: 100, entries: [{ cid: 38769, name: 'Example', addedAt: 1 }] },
                bpbPeakReportFilter: { schemaVersion: 1, favoritesOnly: false },
                bpbFavoriteClimbers: { schemaVersion: 1, entries: [{ cid: 38769, name: 'Example', addedAt: 1, source: 'manual' }] },
            });
            return { local, sync, keys };
        });
        const reports = await context.newPage();
        await reports.addInitScript(() => {
            window.__bpbReportActivationProbe = [];
            for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup']) {
                window.addEventListener(type, event => {
                    const button = document.querySelector<PageElement>('.bpb-report-favorites');
                    const bounds = button?.getBoundingClientRect();
                    window.__bpbReportActivationProbe.push({
                        type, target: (event.target as Element).tagName,
                        favorites: !!button?.contains(event.target as Node), trusted: event.isTrusted,
                        point: { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY },
                        button: bounds ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null,
                    });
                    window.__bpbReportActivationProbe.splice(0, window.__bpbReportActivationProbe.length - 6);
                }, true);
            }
        });
        const captureReports = async (name: string) => {
            if (!process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR) return;
            for (const theme of ['light', 'dark']) {
                await reports.locator('html').evaluate((node, value) => node.dataset.bpbTheme = value, theme);
                for (const [width, height] of [[1440,1000], [390,844]]) {
                    await reports.setViewportSize({ width, height });
                    await reports.locator('#bpb-peak-report-tools').scrollIntoViewIfNeeded();
                    await reports.screenshot({ path: path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR!, `${name}-${theme}-${width}.png`) });
                }
            }
        };
        try {
            await reports.goto(`https://www.peakbagger.com:${port}/peak.aspx?pid=2296&ignored=1`, { waitUntil: 'domcontentloaded' });
            await reports.locator('#bpb-peak-report-tools').waitFor({ state: 'visible' });
            // Ignored climbers and the Favorites source load independently.
            // Wait for both before targeting a control whose label can change
            // as the source resolves, rather than racing that render.
            await reports.waitForFunction(() => document.querySelector<PageElement>('#bpb-selected-reports')?.style.visibility !== 'hidden'
                && document.querySelector<PageElement>('#bpb-peak-report-tools')!.textContent.includes('Show ignored · 1')
                && document.querySelector<PageElement>('.bpb-report-favorites')?.textContent === '☆ Favorite climbers · 0'
                && document.querySelector<PageElement>('.bpb-report-favorites')?.getAttribute('aria-pressed') === 'false');
            // The global dark theme paints site buttons with !important rules.
            // Exercise the packaged cascade and real input so the secondary
            // disclosure stays quiet, accessible and stationary in both states.
            const originalTheme = await reports.locator('html').getAttribute('data-bpb-theme');
            const originalViewport = reports.viewportSize();
            const reveal = reports.locator('#bpb-peak-report-tools .bpb-report-reveal');
            const revealAppearance = () => reveal.evaluate(button => {
                const style = getComputedStyle(button);
                const status = getComputedStyle(document.querySelector<PageElement>('#bpb-peak-report-tools .bpb-report-status[role="status"]')!);
                return { background: style.backgroundColor, border: style.borderWidth,
                    color: style.color, statusColor: status.color, height: button.getBoundingClientRect().height };
            });
            try {
                for (const theme of ['light', 'dark']) {
                    await reports.locator('html').evaluate((html, value) => (html as HTMLElement).dataset.bpbTheme = value, theme);
                    for (const [width, height] of [[1440,1000], [390,844], [320,844]]) {
                        await reports.setViewportSize({ width, height });
                        await reports.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
                        await reports.mouse.move(0, 0);
                        await reports.locator('#bpb-peak-report-tools').scrollIntoViewIfNeeded();
                        const hiddenAppearance = await revealAppearance();
                        check(hiddenAppearance.background === 'rgba(0, 0, 0, 0)' && hiddenAppearance.border === '0px'
                            && hiddenAppearance.color === hiddenAppearance.statusColor && hiddenAppearance.height >= 32,
                        `${theme} ${width}px ignored report action competes with the primary filter or loses its click target: ${JSON.stringify(hiddenAppearance)}`);
                        if (process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR) {
                            await reports.screenshot({ path: path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR!,
                                `peak-quiet-${theme}-${width}.png`) });
                        }
                        await reveal.hover();
                        check(await reveal.evaluate(button => getComputedStyle(button!).textDecorationLine.includes('underline')),
                            `${theme} ${width}px ignored report action offers no hover cue`);
                        const before: PageResult = await reveal.boundingBox();
                        await reveal.click();
                        await reports.waitForFunction(() => document.querySelector<PageElement>('.bpb-report-reveal')?.textContent === 'Hide ignored · 1'
                            && document.querySelector<PageElement>('#bpb-peak-report-tools .bpb-report-status[role="status"]')?.textContent === '30 of 30 selected reports shown');
                        const after: PageResult = await reveal.boundingBox();
                        check(['x', 'y', 'width', 'height'].every(key => Math.abs(before![key] - after![key]) < 0.5),
                            `${theme} ${width}px ignored report action moved when revealed: ${JSON.stringify({ before, after })}`);
                        const revealedAppearance = await revealAppearance();
                        check(revealedAppearance.background === 'rgba(0, 0, 0, 0)' && revealedAppearance.border === '0px',
                            `${theme} ${width}px revealed report action regains button chrome: ${JSON.stringify(revealedAppearance)}`);
                        await reveal.focus();
                        await reports.keyboard.press('Tab');
                        await reports.keyboard.press('Shift+Tab');
                        check(await reveal.evaluate(button => document.activeElement === button && button.matches(':focus-visible')
                            && getComputedStyle(button!).outlineStyle === 'solid' && parseFloat(getComputedStyle(button!).outlineWidth) >= 2),
                        `${theme} ${width}px ignored report action has no visible keyboard focus`);
                        await reports.keyboard.press('Space');
                        await reports.waitForFunction(() => document.querySelector<PageElement>('.bpb-report-reveal')?.textContent === 'Show ignored · 1'
                            && document.querySelector<PageElement>('#bpb-peak-report-tools .bpb-report-status[role="status"]')?.textContent === '29 of 30 selected reports shown');
                    }
                }
            } finally {
                await reports.locator('html').evaluate((html, theme) => {
                    if (theme === null) html.removeAttribute('data-bpb-theme');
                    else (html as HTMLElement).dataset.bpbTheme = theme;
                }, originalTheme);
                await reports.setViewportSize(originalViewport!);
            }
            await reports.locator('.bpb-report-favorites').click();
            const activation = await reports.evaluate(() => window.__bpbReportActivationProbe);
            check(activation.some((event: PageResult) => event.type === 'click' && event.favorites && event.trusted),
                `the ignored peak report fixture received no trusted Favorites click: ${JSON.stringify(activation)}`);
            await reports.waitForFunction(() => document.querySelector<PageElement>('.bpb-report-empty')?.hidden === false);
            await reports.getByRole('button', { name: 'Show 1 ignored reports', exact: true }).click();
            await reports.waitForFunction(() => document.querySelector<PageElement>('.bpb-report-empty')?.hidden === true);
            check(await reports.locator('.bpb-report-favorites').getAttribute('aria-pressed') === 'true',
                'revealing peak reports cleared the favorites preference');
            await captureReports('peak');
            await reports.reload({ waitUntil: 'domcontentloaded' });
            await reports.waitForFunction(() => document.querySelector<PageElement>('.bpb-report-favorites')?.getAttribute('aria-pressed') === 'true'
                && document.querySelector<PageElement>('.bpb-report-empty')?.hidden === false);
            await captureReports('peak-overlap');
            await manager.evaluate(() => chrome.storage.local.set({ bpbFavoriteClimbers: { schemaVersion: 1, entries: [] } }));
            await reports.waitForFunction(() => document.querySelector<PageElement>('.bpb-report-empty')?.textContent.includes('No selected reports from your favorite climbers'));
            await captureReports('peak-empty');
            const authorIds = await reports.locator('#bpb-selected-reports').evaluate(table => [...new Set(
                [...table.querySelectorAll<PageElement>('a[href]')].flatMap(link => {
                    const url = new URL(link.href);
                    return url.pathname.toLowerCase() === '/climber/climber.aspx' ? [Number(url.searchParams.get('cid'))] : [];
                }))]);
            await manager.evaluate(ids => chrome.storage.local.set({
                bpbIgnoredClimbers: { schemaVersion: 1, revision: 101, entries: ids.map(cid => ({ cid, name: 'Example', addedAt: 1 })) },
                bpbPeakReportFilter: { schemaVersion: 1, favoritesOnly: false },
            }), authorIds);
            await reports.waitForFunction(() => document.querySelector<PageElement>('.bpb-report-empty')?.textContent.startsWith('All '));
            await captureReports('peak-all-hidden');
            let releaseBuddy!: () => void, buddyRequested = false;
            const buddyGate = new Promise<void>(resolve => { releaseBuddy = resolve; });
            resources.defer('ignored peak Buddy response', () => releaseBuddy());
            await reports.route('**/report/report.aspx?*', async route => {
                buddyRequested = true; await buddyGate;
                await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Synthetic unavailable Buddy List' }).catch(() => {});
            });
            await manager.evaluate(async () => {
                await chrome.storage.local.remove('bpbBuddyCache');
                await chrome.storage.local.set({ bpbPeakReportFilter: { schemaVersion: 1, favoritesOnly: true } });
                const { bpbSettings } = await chrome.storage.sync.get<StoredRecords>('bpbSettings');
                await chrome.storage.sync.set({ bpbSettings: { ...bpbSettings, favoritesSource: 'buddies' } });
            });
            await waitForCondition(() => buddyRequested, { description: 'ignored peak Buddy request' });
            await reports.waitForFunction(() => document.querySelector<PageElement>('#bpb-peak-report-tools')?.textContent.includes('Loading climbing buddies'));
            await captureReports('peak-loading');
            releaseBuddy!();
            await reports.waitForFunction(() => document.querySelector<PageElement>('#bpb-peak-report-tools')?.textContent.includes('Peakbagger is temporarily unavailable (HTTP 503)'));
            check(await reports.getByRole('button', { name: 'Retry', exact: true }).isVisible(), 'failed peak Buddy refresh offers no retry');
            await captureReports('peak-failed');
        } catch (error) {
            // The outer handler runs after this scope's finally closes the
            // fixture page. Capture its state here while it is still available.
            console.error('Ignored peak report failure state:', await reports.evaluate(() => ({
                favorites: document.querySelector<PageElement>('.bpb-report-favorites')?.textContent,
                pressed: document.querySelector<PageElement>('.bpb-report-favorites')?.getAttribute('aria-pressed'),
                busy: document.querySelector<PageElement>('.bpb-report-favorites')?.getAttribute('aria-busy'),
                empty: document.querySelector<PageElement>('.bpb-report-empty')?.hidden,
                status: document.querySelector<PageElement>('#bpb-peak-report-tools [role="status"]')?.textContent,
                focused: document.activeElement === document.querySelector<PageElement>('.bpb-report-favorites'),
                activation: window.__bpbReportActivationProbe,
            })).catch(() => 'Page inaccessible'));
            console.error('Ignored report frame input:', await Promise.all(reports.frames().map(frame =>
                frame.evaluate(() => window.__bpbReportActivationProbe).catch(() => 'Frame inaccessible'))));
            await (retainBrowserFailure as PageResult)({
                context, fixtureOrigin: `https://www.peakbagger.com:${port}`,
                requests: requestEvidence,
                directory: process.env.BPB_VERIFY_ARTIFACTS
                    ? path.join(process.env.BPB_VERIFY_ARTIFACTS!, 'ignored-peak-reports') : undefined,
            });
            throw error;
        } finally {
            await reports.close();
            await manager.evaluate(async value => {
                await chrome.storage.local.remove(value.keys);
                await chrome.storage.local.set(value.local); await chrome.storage.sync.set(value.sync);
            }, saved);
            await manager.close();
        }
    }

    {
        const manager = await context.newPage();
        await manager.goto(`chrome-extension://${extensionId}/options/favorites.html`);
        const saved = await manager.evaluate(async () => {
            const previous = await chrome.storage.local.get<StoredRecords>('bpbIgnoredClimbers');
            await chrome.storage.local.set({ bpbIgnoredClimbers: { schemaVersion: 1, revision: 200,
                entries: [6723, 38769, 900002].map(cid => ({ cid, name: 'Example', addedAt: 1 })) } });
            return previous;
        });
        const page = await context.newPage();
        const verifyAscentToggleGeometry = async (label: string) => {
            await page.waitForLoadState('load');
            const toggle = page.locator('#pbaf-bar button[aria-controls]');
            const readGeometry = () => toggle.evaluate(node => {
                const { x, y, width, height } = node.getBoundingClientRect();
                return { x: x + scrollX, y: y + scrollY, width, height };
            });
            const checkStable = (before: PageResult, after: PageResult, state: string) => check(
                ['x', 'y', 'width', 'height'].every(key => Math.abs(before[key] - after[key]) < 1),
                `${label} ${state} moved the ascent toggle: ${JSON.stringify({ before, after })}`);
            for (const theme of ['light', 'dark']) {
                await page.locator('html').evaluate((node, value) => node.dataset.bpbTheme = value, theme);
                for (const [width, height] of [[1440, 1000], [1000, 760], [720, 900], [390, 844], [320, 760]]) {
                    await page.setViewportSize({ width, height });
                    await toggle.scrollIntoViewIfNeeded();
                    const before: PageResult = await readGeometry();
                    const capture = async (state: string) => {
                        if (process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR) await page.locator('#pbaf-bar').screenshot({
                            path: path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR!, `${label}-${state}-${theme}-${width}.png`),
                        });
                    };
                    await capture('hidden');
                    await toggle.focus(); await page.keyboard.press('Enter');
                    await page.getByRole('button', { name: /^Hide \d+ ignored ascents$/ }).waitFor({ state: 'visible' });
                    checkStable(before, await readGeometry(), `${theme} ${width}px reveal`);
                    check(await toggle.evaluate(node => document.activeElement === node), `${label} reveal lost keyboard focus`);
                    await capture('shown');
                    await page.keyboard.press('Enter');
                    await page.getByRole('button', { name: /^Show \d+ ignored ascents$/ }).waitFor({ state: 'visible' });
                    checkStable(before, await readGeometry(), `${theme} ${width}px hide`);
                    const bounds = await toggle.boundingBox();
                    check(bounds!.x >= 0 && bounds!.x + bounds!.width <= width, `${label} ${width}px toggle overflowed the viewport`);
                }
            }
        };
        try {
            for (const surface of ['list', 'compact', 'detail']) {
                await page.goto(`https://www.peakbagger.com:${port}/climber/${surface === 'detail'
                    ? 'ascent.aspx?aid=ignored&ignored=1' : `PeakAscents.aspx?pid=1039${surface === 'compact' ? '&compact=1' : ''}`}`,
                { waitUntil: 'domcontentloaded' });
                const reveal = page.getByRole('button', { name: /^Show \d+ ignored (ascents|report)$/ });
                await reveal.waitFor({ state: 'visible' });
                if (surface !== 'detail') await verifyAscentToggleGeometry(surface);
                if (surface === 'detail') {
                    check(await page.locator('#bpb-ascent-report-content').isVisible() === false, 'ignored detail report remained visible');
                    check(await page.locator('#Gmap').isVisible(), 'ignored detail concealed the map');
                    check(await page.locator('#bpb-ascent-report-content iframe').count() === 0, 'ignored detail retained an unsafe player');
                    await page.locator('#bpb-ascent-table-split').waitFor({ state: 'visible' });
                    const readGeometry = () => page.evaluate(() => {
                        const tools = (document.getElementById('bpb-ascent-report-tools') as PageElement | null);
                        const rect = (element: PageResult) => {
                            const { x, y, width, height } = element.getBoundingClientRect();
                            return { x: x + scrollX, y: y + scrollY, width, height };
                        };
                        const table = tools!.closest<PageElement>('table');
                        return { button: rect(tools!.querySelector<PageElement>('button[aria-controls]')),
                            heading: rect(tools!.parentElement!.querySelector<PageElement>('h2')), header: rect(tools!.parentElement),
                            metadata: rect(table!.rows[0]), tableWidth: table!.getBoundingClientRect().width };
                    });
                    const checkStable = (before: PageResult, after: PageResult, label: string) => {
                        for (const name of ['button', 'heading', 'header', 'metadata']) {
                            check(['x', 'y', 'width', 'height'].every(key => Math.abs((before as PageResult)[name][key] - (after as PageResult)[name][key]) < 1),
                                `${label} moved ${name}: ${JSON.stringify({ before: (before as PageResult)[name], after: (after as PageResult)[name] })}`);
                        }
                        check(Math.abs((before as PageResult).tableWidth - (after as PageResult).tableWidth) < 1, `${label} changed report table width`);
                    };
                    for (const theme of ['light', 'dark']) {
                        await page.locator('html').evaluate((node, value) => node.dataset.bpbTheme = value, theme);
                        for (const [width, height] of [[1440, 1000], [720, 900], [390, 844]]) {
                            await page.setViewportSize({ width, height });
                            await reveal.scrollIntoViewIfNeeded();
                            const before = await readGeometry();
                            const capture = async (state: string) => {
                                if (process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR) await page.screenshot({
                                    path: path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR!, `detail-${state}-${theme}-${width}.png`),
                                });
                            };
                            await capture('hidden');
                            await reveal.focus(); await page.keyboard.press('Enter');
                            await page.locator('#bpb-ascent-report-content').waitFor({ state: 'visible' });
                            checkStable(before, await readGeometry(), `${theme} ${width}px reveal`);
                            check(await page.locator('#bpb-ascent-report-content iframe').count() === 0, 'revealed detail must not restore an unsafe srcdoc player');
                            check(await page.locator('h2').filter({ hasText: /^Ascent Trip Report$/ }).count() === 1,
                                'revealed detail duplicated its heading');
                            await capture('shown');
                            await page.locator('#bpb-ascent-report-content a').first().focus();
                            await page.getByRole('button', { name: 'Hide 1 ignored report', exact: true }).evaluate((node: HTMLElement) => node.click());
                            await page.locator('#bpb-ascent-report-content').waitFor({ state: 'hidden' });
                            checkStable(before, await readGeometry(), `${theme} ${width}px hide`);
                            check(await page.evaluate(() => document.activeElement?.textContent === 'Show ignored · 1'), 'detail hiding stranded focus');
                        }
                    }
                }
                if (process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR) {
                    for (const theme of ['light', 'dark']) {
                        await page.locator('html').evaluate((node, value) => node.dataset.bpbTheme = value, theme);
                        for (const [width, height] of [[1440, 1000], [390, 844]]) {
                            await page.setViewportSize({ width, height });
                            await reveal.scrollIntoViewIfNeeded();
                            await page.screenshot({ path: path.join(process.env.BPB_VERIFY_IGNORED_SCREENSHOT_DIR!, `${surface}-${theme}-${width}.png`) });
                        }
                    }
                }
                await page.getByRole('button', { name: /^Show \d+ ignored (ascents|report)$/ }).click();
                await page.getByRole('button', { name: /^Hide \d+ ignored (ascents|report)$/ }).waitFor({ state: 'visible' });
            }
            // Exercise the reported four-digit counts, a digit boundary, and
            // recovery controls disappearing when every loaded row is ignored.
            for (const [label, count, compact, allIgnored] of [
                ['list-ten', 10, false, false], ['list-1431', 1431, false, false],
                ['list-all-hidden', 10, false, true], ['compact-ten', 10, true, false],
            ]) {
                const html = await readFile(path.join(root, 'test', 'fixtures', compact ? 'pages' : 'peakascents',
                    compact ? 'ascent-ignored-compact.html' : '1039-default-full-columns.html'), 'utf8');
                const fixtureHtml = await manager.evaluate(({ html, count, allIgnored }) => {
                    const doc = new window.DOMParser().parseFromString(html, 'text/html');
                    const table = doc.querySelector<PageElement>('table.gray');
                    const rows = [...table!.rows].filter(row => row.cells.length > 1 && row.cells[0].tagName === 'TD');
                    const template = (rows.find(row => row.cells[4]?.textContent.startsWith('TR-')) || rows[0]).cloneNode(true);
                    for (const row of [...table!.rows]) if (row.cells[0]?.tagName === 'TD') row.remove();
                    const body = doc.createElement('tbody');
                    for (let index = 0; index < (count as number); index++) {
                        const row = template.cloneNode(true) as Element, author = row.querySelector<PageElement>('a[href*="climber.aspx?cid="]');
                        author!.href = `climber.aspx?cid=${allIgnored || index === 0 ? 900002 : 900003}`;
                        author!.textContent = 'Example climber'; body.append(row);
                    }
                    table!.append(body); return `<!doctype html>${doc.documentElement.outerHTML}`;
                }, { html, count, allIgnored });
                await manager.evaluate(async () => chrome.storage.local.set({ bpbIgnoredClimbers: {
                    schemaVersion: 1, revision: 201, entries: [{ cid: 900002, name: 'Example', addedAt: 1 }] } }));
                const url = `https://www.peakbagger.com:${port}/climber/PeakAscents.aspx?pid=1039&ignore-layout=${label}`;
                await page.route(url, route => route.fulfill({ contentType: 'text/html', body: fixtureHtml }));
                await page.goto(url, { waitUntil: 'domcontentloaded' });
                await page.getByRole('button', { name: /^Show \d+ ignored ascents$/ }).waitFor({ state: 'visible' });
                await verifyAscentToggleGeometry(label as string);
                await page.unroute(url);
            }
        } finally {
            await page.close();
            await manager.evaluate(async previous => { await chrome.storage.local.remove('bpbIgnoredClimbers'); await chrome.storage.local.set(previous); }, saved);
            await manager.close();
        }
    }

    {
        const filterPage = await context.newPage();
        // Filtering starts at DOMContentLoaded, independently of page images.
        // Hold the legend through navigation and reload to exercise that boundary.
        let releaseLegend!: () => void;
        let pendingLegendLoads = 0;
        const legendGate = new Promise<void>(resolve => { releaseLegend = resolve; });
        resources.defer('ascent-filter pending legend', () => releaseLegend());
        await filterPage.route('**/image/RouteGear/iconlegend.gif', async route => {
            pendingLegendLoads++;
            await legendGate;
            await route.abort().catch(() => {});
        });
        await filterPage.goto(
            `https://www.peakbagger.com:${port}/climber/PeakAscents.aspx?pid=1039`,
            { waitUntil: 'domcontentloaded' }
        );
        await waitForCondition(() => pendingLegendLoads > 0, {
            description: 'pending ascent-filter legend image',
        });
        const mounted = await filterPage.locator('#pbaf-bar').waitFor({ state: 'visible', timeout: 10000 })
            .then(() => true).catch(() => false);
        check(mounted, 'the Chrome ascent filter never mounted');
        check(await filterPage.evaluate(() => document.readyState) === 'interactive',
            'the ascent-filter startup check did not retain its pending page image');
        if (mounted) {
            const before = await filterPage.evaluate(() => ({
                visible: [...document.querySelectorAll<PageElement>('table.gray tr')]
                    .filter(row => row.cells.length > 1 && row.cells[0].tagName === 'TD'
                        && getComputedStyle(row!).display !== 'none').length,
                total: [...document.querySelectorAll<PageElement>('table.gray tr')]
                    .filter(row => row.cells.length > 1 && row.cells[0].tagName === 'TD').length,
                first: document.querySelector<PageElement>('table.gray tr td')?.textContent.trim(),
                controls: document.querySelectorAll<PageElement>('.pbaf-table-sort').length,
                resetIdle: document.querySelector<PageElement>('.pbaf-reset[aria-disabled="true"]')?.getClientRects().length === 1,
                labels: [...document.querySelectorAll<PageElement>('.pbaf-chip-label')].map(label => label.textContent),
                settingsControl: document.querySelector<PageElement>('.pbaf-settings-link')?.tagName
            }));
            let hasBeta = filterPage.locator('.pbaf-chip').filter({ hasText: 'Has beta' });
            await hasBeta.focus();
            await filterPage.keyboard.press('Alt+ArrowLeft');
            const keyboardOrder = await filterPage.locator('.pbaf-chip-label').allTextContents();
            await filterPage.waitForFunction(() => [...document.querySelectorAll<PageElement>('.pbaf-filter-item')]
                .every(item => item.getAnimations().length === 0));
            const favorite = filterPage.locator('.pbaf-chip').filter({ hasText: 'Climbing buddies' });
            const [betaBox, favoriteBox] = await Promise.all([hasBeta.boundingBox(), favorite.boundingBox()]);
            let liftedDragState = null;
            if (betaBox && favoriteBox) {
                const dropPoint = {
                    x: favoriteBox.x + favoriteBox.width / 4,
                    y: favoriteBox.y + favoriteBox.height / 2,
                };
                await filterPage.mouse.move(betaBox.x + betaBox.width / 2, betaBox.y + betaBox.height / 2);
                await filterPage.mouse.down();
                await filterPage.mouse.move(betaBox.x + betaBox.width / 2 - 10, betaBox.y + betaBox.height / 2);
                await filterPage.mouse.move(dropPoint.x, dropPoint.y, { steps: 4 });
                liftedDragState = await filterPage.evaluate(({ x, y }) => {
                    const chip = [...document.querySelectorAll<PageElement>('.pbaf-chip')]
                        .find(control => control.querySelector<PageElement>('.pbaf-chip-label')?.textContent === 'Has beta');
                    const item = chip?.closest<PageElement>('.pbaf-filter-item');
                    const rect = chip?.getBoundingClientRect();
                    return {
                        dragging: item?.hasAttribute('data-pbaf-dragging'),
                        reordering: (document.getElementById('pbaf-bar') as PageElement | null)?.hasAttribute('data-pbaf-reordering'),
                        translate: chip ? getComputedStyle(chip!).translate : null,
                        chipTransform: chip ? getComputedStyle(chip!).transform : null,
                        chipShadow: chip ? getComputedStyle(chip!).boxShadow : null,
                        helperOpacity: item?.querySelector<PageElement>('.pbaf-beta-definition')
                            ? getComputedStyle(item.querySelector<PageElement>('.pbaf-beta-definition')!).opacity
                            : null,
                        movingNeighbors: [...document.querySelectorAll<PageElement>('.pbaf-filter-item')]
                            .filter(candidate => candidate !== item && candidate.getAnimations().length > 0).length,
                        pointerDelta: rect ? Math.hypot(rect.left + rect.width / 2 - x,
                            rect.top + rect.height / 2 - y) : null,
                    };
                }, dropPoint);
                if (process.env.BPB_VERIFY_ASCENT_FILTER_DRAG_SCREENSHOT) {
                    await filterPage.screenshot({ path: process.env.BPB_VERIFY_ASCENT_FILTER_DRAG_SCREENSHOT });
                }
                await filterPage.mouse.up();
                await filterPage.waitForFunction(() =>
                    !document.querySelector<PageElement>('[data-pbaf-dragging], [data-pbaf-settling]'));
            }
            const dragState = await filterPage.evaluate(() => ({
                labels: [...document.querySelectorAll<PageElement>('.pbaf-chip-label')].map(label => label.textContent),
                betaPressed: [...document.querySelectorAll<PageElement>('.pbaf-chip')]
                    .find(control => control.querySelector<PageElement>('.pbaf-chip-label')?.textContent === 'Has beta')
                    ?.getAttribute('aria-pressed'),
                announcement: document.querySelector<PageElement>('.pbaf-order-status')?.textContent,
            }));
            await filterPage.reload({ waitUntil: 'domcontentloaded' });
            await filterPage.locator('#pbaf-bar').waitFor({ state: 'visible', timeout: 10000 });
            await waitForCondition(() => pendingLegendLoads > 1, {
                description: 'pending ascent-filter legend after reload',
            });
            check(await filterPage.evaluate(() => document.readyState) === 'interactive',
                'the ascent-filter reload check did not retain its pending page image');
            const persistedOrder = await filterPage.locator('.pbaf-chip-label').allTextContents();
            hasBeta = filterPage.locator('.pbaf-chip').filter({ hasText: 'Has beta' });
            await hasBeta.focus();
            await filterPage.keyboard.press('Enter');
            const tripReport = filterPage.locator('.pbaf-chip').filter({ hasText: 'Trip report' });
            await tripReport.focus();
            await filterPage.keyboard.press('Enter');

            const originalFilterViewport = filterPage.viewportSize();
            if (process.env.BPB_VERIFY_ASCENT_FILTER_SCREENSHOT) {
                await filterPage.screenshot({ path: process.env.BPB_VERIFY_ASCENT_FILTER_SCREENSHOT });
            }
            if (process.env.BPB_VERIFY_ASCENT_FILTER_NARROW_SCREENSHOT) {
                await filterPage.setViewportSize({ width: 448, height: 760 });
                const layout = await filterPage.locator('#pbaf-bar').evaluate(element => {
                    const rect = element.getBoundingClientRect();
                    return {
                        left: rect.left,
                        right: rect.right,
                        viewport: document.documentElement.clientWidth,
                        scrollWidth: element.scrollWidth,
                        clientWidth: element.clientWidth
                    };
                });
                check(layout.left >= 0 && layout.right <= layout.viewport + 1
                    && layout.scrollWidth <= layout.clientWidth + 1,
                `the narrow ascent filter clips or overflows: ${JSON.stringify(layout)}`);
                await filterPage.screenshot({ path: process.env.BPB_VERIFY_ASCENT_FILTER_NARROW_SCREENSHOT });
            }
            if (process.env.BPB_VERIFY_ASCENT_FILTER_DARK_SCREENSHOT
                    || process.env.BPB_VERIFY_ASCENT_FILTER_DARK_NARROW_SCREENSHOT) {
                const previousTheme = await filterPage.locator('html').getAttribute('data-bpb-theme');
                // Theme storage/bridge behavior is already asserted earlier in
                // this verifier. The Peakbagger MAIN world correctly has no
                // chrome.storage access, so visual-only variants switch the
                // trusted attribute the isolated theme bundle already applied.
                await filterPage.locator('html').evaluate(element => element.setAttribute('data-bpb-theme', 'dark'));
                await filterPage.waitForFunction(() => {
                    if (document.documentElement.getAttribute('data-bpb-theme') !== 'dark') return false;
                    const gps = [...document.querySelectorAll<PageElement>('.pbaf-chip')]
                        .find(control => control.querySelector<PageElement>('.pbaf-chip-label')?.textContent === 'GPS track');
                    return gps && getComputedStyle(gps!).backgroundColor === 'rgb(43, 47, 52)';
                });
                const darkPalette = await filterPage.evaluate(() => {
                    const gps = [...document.querySelectorAll<PageElement>('.pbaf-chip')]
                        .find(control => control.querySelector<PageElement>('.pbaf-chip-label')?.textContent === 'GPS track');
                    const input = document.querySelector<PageElement>('.pbaf-words input');
                    const bar = (document.getElementById('pbaf-bar') as PageElement | null);
                    return {
                        chipBackground: getComputedStyle(gps!).backgroundColor,
                        chipText: getComputedStyle(gps!).color,
                        inputBackground: getComputedStyle(input!).backgroundColor,
                        inputText: getComputedStyle(input!).color,
                        barBackground: getComputedStyle(bar!).backgroundColor
                    };
                });
                check(darkPalette.chipBackground === 'rgb(43, 47, 52)'
                    && darkPalette.chipText === 'rgb(215, 210, 201)'
                    && darkPalette.inputBackground === 'rgb(43, 47, 52)'
                    && darkPalette.inputText === 'rgb(230, 225, 216)'
                    && darkPalette.barBackground === 'rgb(32, 34, 36)',
                `the ascent filter did not apply its owned dark palette: ${JSON.stringify(darkPalette)}`);
                if (process.env.BPB_VERIFY_ASCENT_FILTER_DARK_SCREENSHOT) {
                    await filterPage.setViewportSize(originalFilterViewport!);
                    await filterPage.screenshot({ path: process.env.BPB_VERIFY_ASCENT_FILTER_DARK_SCREENSHOT });
                }
                if (process.env.BPB_VERIFY_ASCENT_FILTER_DARK_NARROW_SCREENSHOT) {
                    await filterPage.setViewportSize({ width: 448, height: 760 });
                    await filterPage.screenshot({ path: process.env.BPB_VERIFY_ASCENT_FILTER_DARK_NARROW_SCREENSHOT });
                }
                await filterPage.locator('html').evaluate((element, value) => {
                    if (value) element.setAttribute('data-bpb-theme', value);
                    else element.removeAttribute('data-bpb-theme');
                }, previousTheme);
            }
            await filterPage.setViewportSize(originalFilterViewport!);
            const firstSort = filterPage.locator('.pbaf-table-sort').first();
            await firstSort.focus();
            await filterPage.keyboard.press('Enter');
            const after = await filterPage.evaluate(() => ({
                visible: [...document.querySelectorAll<PageElement>('table.gray tr')]
                    .filter(row => row.cells.length > 1 && row.cells[0].tagName === 'TD'
                        && getComputedStyle(row!).display !== 'none').length,
                first: document.querySelector<PageElement>('table.gray tr td')?.textContent.trim()
            }));
            const optionsPagePromise = context.waitForEvent('page');
            await filterPage.locator('.pbaf-settings-link').click();
            const linkedOptionsPage = await optionsPagePromise;
            await linkedOptionsPage.waitForLoadState('domcontentloaded');
            const linkedOptionsState = await linkedOptionsPage.evaluate(() => ({
                href: location.href,
                heading: document.querySelector<PageElement>('#beta-settings-heading')?.textContent
            }));
            const readSettingsTopology = () => linkedOptionsPage.evaluate(async () => {
                const [tabs, windows, current] = await Promise.all([
                    chrome.tabs.query({}),
                    chrome.windows.getAll(),
                    chrome.tabs.getCurrent(),
                ]);
                const source = tabs.find(tab => /\/climber\/PeakAscents\.aspx/i.test(tab.url || ''));
                return {
                    options: current
                        ? [{ id: current.id, windowId: current.windowId, active: current.active }]
                        : [],
                    source: source ? { id: source.id, windowId: source.windowId, active: source.active } : null,
                    windowCount: windows.length,
                };
            });
            await waitForCondition(() => linkedOptionsPage.evaluate(async () => {
                const [current, stored] = await Promise.all([
                    chrome.tabs.getCurrent(),
                    chrome.storage.session.get<StoredRecords>('bpbBetaSettingsTabs'),
                ]);
                return current?.id && stored.bpbBetaSettingsTabs?.[current.id]
                    ? current.id
                    : null;
            }), { description: 'the exact Settings tab to register with the worker', timeoutMs: 5_000 });
            const prepareSettingsActivation = async () => {
                await linkedOptionsPage.evaluate(() => { location.hash = 'github'; });
                await linkedOptionsPage.waitForURL(url => url.hash === '#github');
                await filterPage.bringToFront();
                await waitForCondition(async () => {
                    const topology = await readSettingsTopology();
                    return topology.source?.active === true ? topology : null;
                }, { description: 'the source tab to become active', timeoutMs: 5_000 });
            };
            const activateSettings = async (activate: () => Promise<unknown>) => {
                let activationAttempts = 0;
                const attemptActivation = async () => {
                    activationAttempts += 1;
                    await prepareSettingsActivation();
                    await activate();
                    return waitForCondition(async () => {
                        const optionsPages = context.pages().filter((page: Page) =>
                            /\/options\/options\.html/.test(page.url()));
                        const betaPages = optionsPages.filter((page: Page) => page.url().endsWith('#beta'));
                        const controlText = await settingsControl.textContent();
                        return betaPages.length || /try again/i.test(controlText || '') ? {
                            betaPages,
                            urls: optionsPages.map((page: Page) => page.url()),
                            controlText,
                        } : null;
                    }, { description: 'trusted Settings navigation', timeoutMs: 5_000 });
                };
                let route;
                try {
                    route = await attemptActivation();
                    if (!route.betaPages.length && /try again/i.test(route.controlText || '')) {
                        route = await attemptActivation();
                    }
                } catch (error) {
                    const [topology, control, registration] = await Promise.all([
                        readSettingsTopology().catch(readError => ({ error: readError.message })),
                        settingsControl.evaluate(element => ({
                            text: element.textContent,
                            disabled: (element as HTMLButtonElement).disabled,
                            status: document.querySelector<PageElement>('.pbaf-settings-status')?.textContent || '',
                        })).catch(readError => ({ error: readError.message })),
                        linkedOptionsPage.evaluate(async () => {
                            const [current, stored] = await Promise.all([
                                chrome.tabs.getCurrent(),
                                chrome.storage.session.get<StoredRecords>('bpbBetaSettingsTabs'),
                            ]);
                            return {
                                currentId: current?.id || null,
                                registered: !!(current?.id && stored.bpbBetaSettingsTabs?.[current.id]),
                            };
                        }).catch(readError => ({ error: readError.message })),
                    ]);
                    throw new Error(`Trusted Settings navigation did not settle: ${JSON.stringify({
                        urls: context.pages().map((page: Page) => page.url()),
                        topology,
                        control,
                        registration,
                        activationAttempts,
                    })}`, { cause: error });
                }
                if (!route.betaPages.includes(linkedOptionsPage) || route.betaPages.length !== 1) {
                    throw new Error(`Settings navigation did not reuse the exact tab: ${JSON.stringify({
                        urls: route.urls,
                        controlText: route.controlText,
                    })}`);
                }
                return readSettingsTopology();
            };
            const settingsControl = filterPage.locator('.pbaf-settings-link');
            const backgroundShortcut = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';
            const shortcutTopology = await activateSettings(async () => {
                await settingsControl.focus();
                await filterPage.keyboard.press(backgroundShortcut);
            });
            const middleTopology = await activateSettings(() =>
                settingsControl.click({ button: 'middle' }));
            const keyboardTopology = await activateSettings(async () => {
                await settingsControl.focus();
                await filterPage.keyboard.press('Enter');
            });
            await prepareSettingsActivation();
            const beforeNewWindow = await readSettingsTopology();
            await settingsControl.focus();
            await filterPage.keyboard.press('Shift+Enter');
            await linkedOptionsPage.waitForURL(url => url.hash === '#beta');
            const newWindowTopology = await waitForCondition(async () => {
                const topology = await readSettingsTopology();
                return topology.options[0]?.windowId !== topology.source?.windowId
                    && topology.windowCount === beforeNewWindow.windowCount + 1
                    ? topology
                    : null;
            }, { description: 'trusted Settings new-window disposition', timeoutMs: 5_000 });
            const exactSettingsReuse = [shortcutTopology, middleTopology, keyboardTopology, newWindowTopology]
                .every(state => state.options.length === 1);
            const backgroundIntent = [shortcutTopology, middleTopology].every(state =>
                state.source?.active === true
                && state.options[0]?.active === false
                && state.source.windowId === state.options[0]?.windowId);
            const keyboardIntent = keyboardTopology.options[0]?.active === true
                && keyboardTopology.source?.active === false;
            const newWindowIntent = newWindowTopology.options[0]?.active === true
                && newWindowTopology.source?.active === true
                && newWindowTopology.options[0]?.windowId !== newWindowTopology.source?.windowId
                && newWindowTopology.windowCount === beforeNewWindow.windowCount + 1;
            await linkedOptionsPage.close();
            check(before.controls > 1 && before.visible === before.total && before.resetIdle
                && JSON.stringify(before.labels) === JSON.stringify([
                    'Climbing buddies', 'GPS track', 'Trip report', 'Link', 'Has beta'
                ])
                && JSON.stringify(keyboardOrder) === JSON.stringify([
                    'Climbing buddies', 'GPS track', 'Trip report', 'Has beta', 'Link'
                ])
                && JSON.stringify(dragState.labels) === JSON.stringify([
                    'Has beta', 'Climbing buddies', 'GPS track', 'Trip report', 'Link'
                ])
                && liftedDragState?.dragging === true
                && liftedDragState.reordering === true
                && liftedDragState.translate !== 'none'
                && liftedDragState.chipTransform !== 'none'
                && liftedDragState.chipShadow !== 'none'
                && liftedDragState.helperOpacity === '0'
                && liftedDragState.movingNeighbors > 0
                && liftedDragState.pointerDelta! <= 3
                && dragState.betaPressed === 'false'
                && /Has beta moved to position 1 of 6/.test(dragState.announcement || '')
                && JSON.stringify(persistedOrder) === JSON.stringify(dragState.labels)
                && before.settingsControl === 'BUTTON'
                && linkedOptionsState.href.endsWith('/options/options.html#beta')
                && linkedOptionsState.heading === 'Ascent beta filter'
                && exactSettingsReuse && backgroundIntent && keyboardIntent && newWindowIntent
                && after.visible < before.visible && after.first !== before.first,
            `the Chrome ascent filter did not preserve reorder, trusted Settings dispositions and exact-tab reuse, first-use rows, filtering, and keyboard sorting: ${JSON.stringify({
                before,
                keyboardOrder,
                liftedDragState,
                dragState,
                persistedOrder,
                after,
                linkedOptionsState,
                shortcutTopology,
                middleTopology,
                keyboardTopology,
                beforeNewWindow,
                newWindowTopology,
            })}`);
        }
        releaseLegend!();
        await filterPage.close();
    }

    // --- Owner-only full-profile backup surface ----------------------------
    {
        const profilePage = await context.newPage();
        await profilePage.goto(
            `https://www.peakbagger.com:${port}/climber/ClimbListC.aspx?cid=900001&j=-1&y=9999`,
            { waitUntil: 'load' }
        );
        // Wait for the asserted content, not merely for the container to be
        // visible. The panel mounts before it is filled, so a visibility-only
        // wait samples a half-built surface and reports empty strings for a
        // surface that was about to be correct.
        const state: PageResult = await profilePage.waitForFunction(selector => {
            const panel = document.querySelector<PageElement>(selector);
            const primary = panel?.querySelector<PageElement>('.bpb-profile-primary')?.textContent || '';
            return primary
                ? { copy: panel!.textContent || '', primary }
                : false;
        }, surfaceSelectors.profileBackup, { timeout: 10000 })
            .then((handle: JSHandle) => handle.jsonValue())
            .catch(() => null);
        const diagnostics = state || await profilePage.evaluate(selector => ({
            url: location.href,
            readyState: document.readyState,
            title: document.title,
            panel: document.querySelector<PageElement>(selector)?.textContent || null,
            filterMounted: Boolean((document.getElementById('pbaf-bar') as PageElement | null)),
        }), surfaceSelectors.profileBackup);
        check(state?.primary === 'Back up all ascents and TRs' && /fixture\/backup/.test(state.copy),
            `the Chrome full-profile backup surface did not mount for its verified owner: ${JSON.stringify(diagnostics)}`);
        fixture!.holdProfileLists();
        const readsBefore = fixture!.requests.profileListReads, abortsBefore = fixture!.requests.cancelledProfileReads;
        try {
            await profilePage.goto(`https://www.peakbagger.com:${port}/climber/ClimbListC.aspx?cid=900001&y=2024`);
            if (process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR) await mkdir(process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR, { recursive: true });
            await verifyProfilePreparation({
                evaluate: (fn: () => unknown) => profilePage.evaluate(fn), wait: (fn: () => unknown) => profilePage.waitForFunction(fn),
                click: (selector: string) => profilePage.locator(selector).click(),
                key: (selector: string, value: string) => profilePage.locator(selector).press(value),
                resize: (width: number, height: number) => profilePage.setViewportSize({ width, height }),
                screenshot: process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR ? (name: string) => profilePage.locator(surfaceSelectors.profileBackup).screenshot({
                    path: path.join(process.env.BPB_VERIFY_PROFILE_PREPARATION_DIR!, `chrome-${name}.png`),
                }) : null,
                readStarted: () => waitForCondition(() => fixture.requests.profileListReads > readsBefore, { description: 'held profile-list request' }),
                readAborted: () => waitForCondition(() => fixture.requests.cancelledProfileReads > abortsBefore, { description: 'cancelled profile-list transport' }),
            });
        } finally { fixture!.releaseProfileLists(); }
        await profilePage.close();
    }

    // --- Postback ascent-list headers --------------------------------------
    // Only the real manifest separates the sorter from Peakbagger's inline
    // onclick. Click a header before the sorter has wired up: its guard must
    // hold it, then sort in place, or hand it back if it declines the table.
    for (const declined of [false, true]) {
        const listPage = await context.newPage();
        // The document's listener runs before the sorter's own window listener.
        await listPage.addInitScript(removeRows => document.addEventListener('DOMContentLoaded', () => {
            if (removeRows) for (const cell of document.querySelectorAll('table.gray td')) cell.closest('tr')?.remove();
            document.querySelector<HTMLButtonElement>('th button[onclick*="AscentDate desc"]')?.click();
            const { dataset } = document.documentElement;
            dataset.earlyClick = JSON.stringify({
                sorterMounted: Boolean(document.querySelector('.pbaf-table-sort')), native: dataset.nativeSort ?? null,
                changeSort: typeof (window as { ChangeSort?: unknown }).ChangeSort,
            });
        }), declined);
        await listPage.goto(`https://www.peakbagger.com:${port}/climber/climblistc.aspx?cid=900001`, { waitUntil: 'load' });
        const settled = await listPage.waitForFunction(expectNative => expectNative
            ? document.documentElement.dataset.nativeSort === 'AscentDate desc'
            : document.querySelector('table.gray .pbaf-date-sort')?.closest('th')?.getAttribute('aria-sort') === 'descending'
                && Boolean(document.getElementById('pbaf-bar')), declined, { timeout: 10000 })
            .then(() => true).catch(() => false);
        const state = await listPage.evaluate(() => ({
            early: JSON.parse(document.documentElement.dataset.earlyClick || 'null') as { sorterMounted: boolean; native: string | null; changeSort: string } | null,
            native: document.documentElement.dataset.nativeSort ?? null,
        }));
        check(settled && state.early?.sorterMounted === false && state.early.changeSort === 'function'
            && state.early.native === null && state.native === (declined ? 'AscentDate desc' : null),
        `an early postback sort click was not ${declined ? 'handed back' : 'held and sorted in place'}: ${JSON.stringify({ settled, ...state })}`);
        await listPage.close();
    }

    // --- All-years links ---------------------------------------------------
    // The hover card and Settings link to `y=9999`, which the server ignores.
    {
        const listPage = await context.newPage();
        const start = `https://www.peakbagger.com:${port}/list.aspx?lid=95005&sort=ascent&cid=900001&u=ft`;
        await listPage.goto(start, { waitUntil: 'load' });
        // Hold the year post, so the outgoing page has time to act wrongly. A
        // page cannot be read while its navigation is pending, so it reports
        // for itself: true as soon as backup appears, or false after a second.
        await listPage.addInitScript(selector => {
            if (!/[?&]y=9999/.test(location.search)) return;
            const report = (backup: boolean) => { observer.disconnect(); console.log(`bpb-outgoing-backup:${backup}`); };
            const observer = new MutationObserver(() => { if (document.querySelector(selector)) report(true); });
            observer.observe(document, { childList: true, subtree: true });
            document.addEventListener('DOMContentLoaded', () => setTimeout(() => {
                if (!document.querySelector(selector)) report(false);
            }, 1000));
        }, surfaceSelectors.profileBackup);
        const reported = listPage.waitForEvent('console', {
            predicate: (message: { text(): string }) => message.text().startsWith('bpb-outgoing-backup:'), timeout: 10000,
        }).then((message: { text(): string }) => message.text(), () => 'no report');
        fixture!.holdProfileLists();
        const postsBefore = fixture!.requests.profileListReads;
        let outgoing = '';
        try {
            await listPage.evaluate(url => { location.href = url; },
                `https://www.peakbagger.com:${port}/climber/ClimbListC.aspx?cid=900001&sort=ascentdated&j=-1&y=9999`);
            await waitForCondition(() => fixture!.requests.profileListReads > postsBefore, { description: 'held all-years post' });
            outgoing = await reported;
        } finally { fixture!.releaseProfileLists(); }
        check(outgoing === 'bpb-outgoing-backup:false' && fixture!.requests.profileListReads === postsBefore + 1,
            `profile backup started on a page that was being replaced: ${outgoing}`);
        const state = () => listPage.evaluate(() => ({
            year: document.querySelector<HTMLInputElement>('#HideYear')?.value ?? null,
            sort: document.querySelector('table.gray .pbaf-date-sort')?.closest('th')?.getAttribute('aria-sort') ?? null,
            search: location.search,
        }));
        const arrived = await listPage.waitForFunction(() => document.querySelector<HTMLInputElement>('#HideYear')?.value === '9999'
            && Boolean(document.getElementById('pbaf-bar')), undefined, { timeout: 10000 }).then(() => true).catch(() => false);
        const landed = await state();
        // A page restored from the back/forward cache fires no load event.
        await listPage.goBack({ waitUntil: 'commit' });
        check(arrived && landed.sort === 'descending' && !/[?&]y=/.test(landed.search) && listPage.url() === start,
            `an all-years link did not open every year, newest first, with a working Back: ${JSON.stringify({ arrived, landed, back: listPage.url() })}`);
        await listPage.close();
    }

    // --- Buddy List sorter-only surface ------------------------------------
    {
        const buddyPage = await context.newPage();
        await buddyPage.goto(
            `https://www.peakbagger.com:${port}/report/report.aspx?r=b&cid=900001`,
            { waitUntil: 'load' }
        );
        const controls = buddyPage.locator('#RGridView .pbaf-table-sort');
        const mounted = await controls.first().waitFor({ state: 'visible', timeout: 10000 })
            .then(() => true).catch(() => false);
        check(mounted, 'the Chrome Buddy List sorter never mounted through the real manifest');
        if (mounted) {
            const before = await buddyPage.evaluate(() => ({
                labels: [...document.querySelectorAll<PageElement>('#RGridView .pbaf-table-sort')]
                    .map(control => control.firstChild!.textContent!.trim()),
                betaBar: !!(document.getElementById('pbaf-bar') as PageElement | null),
                firstPeak: document.querySelector<PageElement>('#RGridView tr:nth-child(2) td:nth-child(4)')?.textContent.trim()
            }));
            await buddyPage.getByRole('button', { name: /^Peak or Point\./ }).click();
            const after = await buddyPage.evaluate(() => ({
                firstPeak: document.querySelector<PageElement>('#RGridView tr:nth-child(2) td:nth-child(4)')?.textContent.trim(),
                sort: document.querySelector<PageElement>('#RGridView th:nth-child(4)')?.getAttribute('aria-sort')
            }));
            check(before.labels.length === 6 && before.betaBar === false
                && after.sort === 'ascending' && after.firstPeak !== before.firstPeak,
            `the Chrome Buddy List did not expose six sorter-only controls: ${JSON.stringify({ before, after })}`);
        }
        await buddyPage.close();
    }

    // --- Peak List sorter-only surface -------------------------------------
    {
        const listPage = await context.newPage();
        await listPage.goto(
            `https://www.peakbagger.com:${port}/list.aspx?lid=95005&sort=ascent&cid=900001&u=ft`,
            { waitUntil: 'load' }
        );
        const controls = listPage.locator('table.gray').first().locator('.pbaf-table-sort');
        const mounted = await controls.first().waitFor({ state: 'visible', timeout: 10000 })
            .then(() => true).catch(() => false);
        check(mounted, 'the Chrome Peak List sorter never mounted through the real manifest');
        if (mounted) {
            const before = await listPage.evaluate(() => {
                const table = document.querySelector<PageElement>('table.gray');
                const rows = [...table!.rows]
                    .filter(row => row.cells.length === 8 && row.cells[0].tagName === 'TD');
                return {
                    labels: [...table!.querySelectorAll<PageElement>('.pbaf-table-sort')]
                        .map(control => control.firstChild!.textContent!.trim()),
                    betaBar: !!(document.getElementById('pbaf-bar') as PageElement | null),
                    firstPeak: rows[0]?.cells[1].textContent.trim(),
                    url: location.href,
                    horizontalOverflow: document.documentElement.scrollWidth
                        > document.documentElement.clientWidth
                };
            });
            await controls.nth(1).click();
            const after = await listPage.evaluate(() => {
                const table = document.querySelector<PageElement>('table.gray');
                const rows = [...table!.rows]
                    .filter(row => row.cells.length === 8 && row.cells[0].tagName === 'TD');
                return {
                    firstPeak: rows[0]?.cells[1].textContent.trim(),
                    sort: table!.rows[0].cells[1].getAttribute('aria-sort'),
                    url: location.href
                };
            });
            check(before.labels.length === 8 && before.betaBar === false
                && before.horizontalOverflow === false
                && after.sort === 'ascending' && after.firstPeak !== before.firstPeak
                && after.url === before.url,
            `the Chrome Peak List did not expose eight in-place sort controls: ${JSON.stringify({ before, after })}`);
        }
        // Another climber's list links to yours; yours needs no link.
        const mine = listPage.locator('#bpb-list-my-ascents');
        const onOwnList = await mine.count();
        const otherList = `https://www.peakbagger.com:${port}/list.aspx?lid=95005&sort=ascent&cid=710001&u=ft`;
        await listPage.goto(otherList, { waitUntil: 'load' });
        const styled = await mine.evaluate(link => getComputedStyle(link).display).catch(() => 'missing');
        if (styled === 'block') await mine.click();
        await listPage.waitForURL(/[?&]cid=900001(?:&|$)/, { timeout: 10000 }).catch(() => {});
        const arrived = { url: listPage.url(), links: await mine.count() };
        await listPage.goBack({ waitUntil: 'commit' });
        check(onOwnList === 0 && styled === 'block' && arrived.links === 0
            && arrived.url === otherList.replace('710001', '900001') && listPage.url() === otherList,
        `the Chrome Peak List did not link another climber's list to your own: ${JSON.stringify({ onOwnList, styled, arrived, back: listPage.url() })}`);
        await listPage.close();
    }

    // --- Trip-report editor on the real ascent form --------------------------
    // Real typing, real keyboard shortcuts, and real input rules against the
    // TipTap surface and the CodeMirror markdown pane, which jsdom cannot
    // cover with fidelity.
    {
        const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
        const editorTheme = process.env.BPB_VERIFY_EDITOR_THEME || 'dark';
        let reportOptionsPage = null;
        if (extensionId) {
            reportOptionsPage = await context.newPage();
            await reportOptionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
            await reportOptionsPage.evaluate(async theme => {
                const current = (await chrome.storage.sync.get<StoredRecords>('bpbSettings')).bpbSettings || {};
                await chrome.storage.sync.set({
                    bpbSettings: {
                        ...current,
                        addReportCredit: true,
                        ...(['light', 'dark'].includes(theme!) && { theme })
                    }
                });
            }, editorTheme || null);
        }
        const editorUrl = `https://www.peakbagger.com:${port}/climber/ascentedit.aspx?cid=900001`;
        const editorPage = await context.newPage();
        const editorErrors: string[] = [];
        editorPage.on('pageerror', error => editorErrors.push(String(error)));
        await editorPage.goto(editorUrl, { waitUntil: 'load' });

        const mounted = await editorPage.locator('#bpb-report-editor').waitFor({ state: 'visible', timeout: 10000 })
            .then(() => true).catch(() => false);
        check(mounted, `the trip-report editor never mounted on the real form (errors=${JSON.stringify(editorErrors)})`);

        if (mounted) {
            const draftsManagerPagePromise = context.waitForEvent('page', { timeout: 5000 }).catch(() => null);
            await editorPage.getByRole('button', { name: 'Manage TR drafts', exact: true }).click();
            const draftsManagerPage = await draftsManagerPagePromise;
            const draftsManagerReady = draftsManagerPage
                ? await waitForCondition(() => draftsManagerPage.evaluate(
                    readDraftsManagerReadiness, `chrome-extension://${extensionId}/options/drafts.html`,
                ), {
                    description: 'the Chrome standalone drafts manager destination to finish loading',
                    timeoutMs: 5_000,
                    isReady: ((state: PageResult) => state!.ready) as PageResult,
                }).catch(error => { check(false, error.message); return null; })
                : null;
            const draftsManagerUrl = draftsManagerReady?.url || '';
            // The manager is its own page, so this also proves the standalone
            // page boots: its own bundle, the shared theme bootstrap, and the
            // draft this editor just saved rendered on it.
            // Seeding from the manager's own page proves two things at once: the
            // standalone page renders a draft, and it still picks up a write
            // made while it is open, which is how a second tab autosaving looks.
            const draftsManagerState: PageResult = draftsManagerReady
                ? await draftsManagerPage!.evaluate(async () => {
                    await chrome.storage.local.set({
                        'bpbReportDraft:900001:a4242': {
                            text: 'Standalone drafts page verification',
                            mode: 'rich',
                            savedAt: Date.now(),
                            label: { peak: 'Verification Peak', date: '7/30/2026' },
                        },
                    });
                    const deadline = Date.now() + 5000;
                    while (Date.now() < deadline
                        && !document.querySelector<PageElement>('.drafts-list li')) {
                        await new Promise(resolve => setTimeout(resolve, 50));
                    }
                    return {
                        heading: document.querySelector<PageElement>('h1')?.textContent,
                        rows: document.querySelectorAll<PageElement>('.drafts-list li').length,
                        title: document.querySelector<PageElement>('.drafts-list .draft-title')?.textContent,
                        theme: document.documentElement.getAttribute('data-bpb-theme'),
                        sidebar: !!document.querySelector<PageElement>('.side-nav'),
                    };
                }).catch(error => ({ error: String(error) }))
                : null;
            let draftsCopyState: PageResult = null;
            if (draftsManagerPage && draftsManagerState?.rows === 1) {
                await draftsManagerPage.evaluate(() => {
                    Object.defineProperty(navigator, 'clipboard', {
                        configurable: true,
                        value: { writeText: () => { throw new Error('verification clipboard refusal'); } },
                    });
                });
                const copyControl = draftsManagerPage.locator('[data-action="copy"]').first();
                await copyControl.click();
                await draftsManagerPage.locator('#drafts-copy-fallback').waitFor({ state: 'visible' });
                draftsCopyState = await draftsManagerPage.evaluate(() => {
                    const value = (document.getElementById('drafts-copy-fallback-value') as PageElement | null);
                    return {
                        value: value?.value,
                        focused: document.activeElement === value,
                        selectionStart: value?.selectionStart,
                        selectionEnd: value?.selectionEnd,
                        label: value?.getAttribute('aria-label'),
                        horizontalOverflow: document.documentElement.scrollWidth
                            > document.documentElement.clientWidth,
                    };
                });
                if (process.env.BPB_VERIFY_DRAFT_COPY_SCREENSHOT) {
                    await draftsManagerPage.screenshot({
                        path: process.env.BPB_VERIFY_DRAFT_COPY_SCREENSHOT,
                        fullPage: true,
                    });
                }
                const previousViewport = draftsManagerPage.viewportSize();
                await draftsManagerPage.setViewportSize({ width: 420, height: 720 });
                const narrowOverflow = await draftsManagerPage.evaluate(() =>
                    document.documentElement.scrollWidth > document.documentElement.clientWidth);
                if (process.env.BPB_VERIFY_DRAFT_COPY_NARROW_SCREENSHOT) {
                    await draftsManagerPage.screenshot({
                        path: process.env.BPB_VERIFY_DRAFT_COPY_NARROW_SCREENSHOT,
                        fullPage: true,
                    });
                }
                await draftsManagerPage.keyboard.press('Escape');
                const dismissed = await draftsManagerPage.evaluate(() => ({
                    hidden: (document.getElementById('drafts-copy-fallback') as PageElement | null)?.hidden,
                    focusReturned: (document.activeElement as HTMLElement | null)?.dataset?.action === 'copy',
                }));
                draftsCopyState.narrowOverflow = narrowOverflow;
                draftsCopyState.dismissed = dismissed;
                if (previousViewport) await draftsManagerPage.setViewportSize(previousViewport!);
            }
            check(draftsManagerUrl === `chrome-extension://${extensionId}/options/drafts.html`
                && draftsManagerState?.heading === 'Trip report drafts'
                && draftsManagerState.rows === 1
                && /Verification Peak/.test(draftsManagerState.title || '')
                && draftsManagerState.sidebar === false
                && draftsCopyState?.value === 'Standalone drafts page verification'
                && draftsCopyState.focused
                && draftsCopyState.selectionStart === 0
                && draftsCopyState.selectionEnd === draftsCopyState.value.length
                && draftsCopyState.label === 'Markdown to copy manually'
                && draftsCopyState.horizontalOverflow === false
                && draftsCopyState.narrowOverflow === false
                && draftsCopyState.dismissed?.hidden
                && draftsCopyState.dismissed?.focusReturned,
            `the report editor did not open a working standalone drafts manager: ${JSON.stringify({
                draftsManagerUrl, draftsManagerState, draftsCopyState
            })}`);
            if (draftsManagerPage) await draftsManagerPage.close();
            if (process.env.BPB_VERIFY_DRAFT_MANAGER_SCREENSHOT) {
                await editorPage.locator('#bpb-report-editor').screenshot({
                    path: process.env.BPB_VERIFY_DRAFT_MANAGER_SCREENSHOT,
                });
            }
            if (process.env.BPB_VERIFY_DRAFT_MANAGER_NARROW_SCREENSHOT) {
                const previousViewport = editorPage.viewportSize();
                await editorPage.setViewportSize({ width: 390, height: 760 });
                await editorPage.locator('#bpb-report-editor').screenshot({
                    path: process.env.BPB_VERIFY_DRAFT_MANAGER_NARROW_SCREENSHOT,
                });
                if (previousViewport) await editorPage.setViewportSize(previousViewport!);
            }

            await editorPage.locator('#GPXUpload').setInputFiles(fixture!.gpxPath);
            const uploadState = await editorPage.waitForFunction(() => {
                const process = document.querySelector<PageElement>('.bpb-process-button');
                const date = (document.getElementById('DateText') as PageElement | null)?.value || '';
                const now = new Date();
                const pad = (value: number) => String(value).padStart(2, '0');
                const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
                return process ? {
                    date,
                    today,
                    label: process.textContent,
                    ariaLabel: process.getAttribute('aria-label'),
                    nativePreviewHidden: (document.getElementById('GPXPreview') as PageElement | null)
                        ?.classList.contains('bpb-native-preview-hidden') || false
                } : false;
            }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
            check(uploadState?.date === uploadState?.today
                && /Process/.test(uploadState?.label || '')
                && uploadState?.ariaLabel === 'Process the chosen GPX and fill this form'
                && uploadState?.nativePreviewHidden,
            `the Chrome ascent editor did not autofill its date and swap trusted GPX selection to Process: ${
                JSON.stringify(uploadState)}`);

            // Local-file processing must use the authenticated ascent page for
            // Peakbagger reads. A worker fetch can be challenged even while the
            // signed-in page is accepted, and would be invisible in that page's
            // Network panel. Use an exact production-origin fixture here because
            // the deliberately narrow page bridge rejects the port-backed visual
            // fixture above, just as it rejects any non-production origin.
            const localGpxEditorUrl =
                'https://www.peakbagger.com/climber/ascentedit.aspx?cid=900001';
            const localGpxLoginUrl = 'https://www.peakbagger.com/Default.aspx';
            const localGpxSinglePeakUrl =
                'https://www.peakbagger.com/Async/pllbb2.aspx?miny=1&maxy=2&minx=3&maxx=4';
            await context.unroute(localGpxLoginUrl);
            await context.unroute(localGpxSinglePeakUrl);
            const localGpxRequestFrames: { kind: string; frameUrl: string }[] = [];
            await context.route(localGpxEditorUrl, route => route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: ascentEditFixture,
            }));
            await context.route(localGpxLoginUrl, route => {
                let frameUrl = null;
                try { frameUrl = route.request().frame().url(); }
                catch { /* A worker request has no frame. */ }
                localGpxRequestFrames.push({ kind: 'html', frameUrl: frameUrl! });
                return route.fulfill({
                    status: 200,
                    contentType: 'text/html',
                    body: `<html><div>Logged in: Test Climber |
                        <a href="/climber/climber.aspx?cid=900001">My Home Page</a>
                        <a href="/climber/climberedit.aspx?cid=900001">Edit Account</a>
                    </div></html>`,
                });
            });
            await context.route('**/Async/pllbb2.aspx?**', route => {
                let frameUrl = null;
                try { frameUrl = route.request().frame().url(); }
                catch { /* A worker request has no frame. */ }
                localGpxRequestFrames.push({ kind: 'peaks', frameUrl: frameUrl! });
                return route.fulfill({
                    status: 200,
                    contentType: 'text/xml',
                    body: '<p></p>',
                });
            });
            const localGpxPage = await context.newPage();
            await localGpxPage.goto(localGpxEditorUrl);
            await localGpxPage.locator('#GPXUpload').setInputFiles(fixture!.gpxPath);
            await localGpxPage.locator('.bpb-process-button').click();
            const localGpxResult = await localGpxPage.waitForFunction(() => {
                const status = document.querySelector<PageElement>('.bpb-upload-status-error');
                if (!status) return false;
                return {
                    status: status.textContent,
                    processPresent: !!document.querySelector<PageElement>('.bpb-process-button'),
                    nativePreviewHidden: (document.getElementById('GPXPreview') as PageElement | null)
                        ?.classList.contains('bpb-native-preview-hidden') || false,
                };
            }, null, { timeout: 15000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
            const localGpxRequestKinds = localGpxRequestFrames.map(request => request.kind);
            check(/Summits were searched along the whole track/i.test(localGpxResult?.status || '')
                && !localGpxResult?.processPresent
                && !localGpxResult?.nativePreviewHidden
                && localGpxRequestKinds.filter(kind => kind === 'html').length === 1
                && localGpxRequestKinds.filter(kind => kind === 'peaks').length >= 1
                && localGpxRequestFrames.every(request => request.frameUrl === localGpxEditorUrl),
            `local GPX processing did not keep authenticated reads in its ascent page: ${JSON.stringify({
                localGpxResult, localGpxRequestFrames,
            })}`);
            await localGpxPage.close();

            const creditState = await editorPage.waitForFunction(() => {
                const link = document.querySelector<PageElement>('#bpb-report-editor a[href*="better-peakbagger"]');
                const textarea = (document.getElementById('JournalText') as PageElement | null);
                return link && textarea?.value.includes(link.href) ? {
                    href: link.href,
                    serialized: textarea.value
                } : false;
            }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
            check(creditState?.href === storeUrls.chrome
                && creditState.serialized.includes(storeUrls.chrome),
            `the Chrome report credit did not render and serialize its store URL: ${JSON.stringify(creditState)}`);

            // Enter lossy source through Plain, where every input re-runs the
            // same guard used for initial server reports and restored drafts.
            // This proves the parser guard in the shipped isolated-world bundle
            // and inspects both wide and narrow layout without exposing the
            // user's browser or display.
            const guardSource = '[unknown]route[/unknown] [b onclick="run()"]note[/b] [li]orphan[/li]';
            await editorPage.getByRole('button', { name: 'Plain', exact: true }).click();
            await editorPage.locator('#JournalText').fill(guardSource);
            const readConversionLayout = () => editorPage.evaluate(() => {
                const editor = (document.getElementById('bpb-report-editor') as PageElement | null);
                const guard = editor?.querySelector<PageElement>('.bpb-re-conversion');
                const copy = guard?.querySelector<PageElement>('.bpb-re-conversion-text');
                const action = guard?.querySelector<PageElement>('.bpb-re-convert');
                const editorRect = editor?.getBoundingClientRect();
                const guardRect = guard?.getBoundingClientRect();
                const copyRect = copy?.getBoundingClientRect();
                const actionRect = action?.getBoundingClientRect();
                const modeButtons = [...(editor?.querySelectorAll<PageElement>('.bpb-re-mode') || [])];
                return editorRect && guardRect && copyRect && actionRect ? {
                    mode: editor!.dataset.mode,
                    text: copy!.textContent,
                    action: action!.textContent,
                    visible: getComputedStyle(guard!).display !== 'none',
                    withinEditor: guardRect.left >= editorRect.left - 1
                        && guardRect.right <= editorRect.right + 1,
                    withinViewport: editorRect.left >= -1 && editorRect.right <= innerWidth + 1,
                    noOverlap: copyRect.right <= actionRect.left + 1
                        || copyRect.bottom <= actionRect.top + 1,
                    noHorizontalOverflow: editor!.scrollWidth <= editor!.clientWidth + 1,
                    actionVisible: actionRect.width > 0 && actionRect.height > 0,
                    modeButtonsSingleLine: modeButtons.every(button => button.scrollHeight <= button.clientHeight + 1
                        && button.scrollWidth <= button.clientWidth + 1),
                    modeButtonsWithinViewport: modeButtons.every(button => {
                        const rect = button.getBoundingClientRect();
                        return rect.left >= -1 && rect.right <= innerWidth + 1;
                    }),
                } : null;
            });
            const wideConversion = await readConversionLayout();
            check(wideConversion?.mode === 'plain' && wideConversion.visible
                && /\[unknown\]/.test(wideConversion.text || '')
                && /onclick on \[b\]/.test(wideConversion.text || '')
                && /\[li\] nesting/.test(wideConversion.text || '')
                && wideConversion.action === 'Convert anyway'
                && wideConversion.withinEditor && wideConversion.noOverlap
                && wideConversion.noHorizontalOverflow && wideConversion.actionVisible
                && wideConversion.modeButtonsSingleLine,
            `the wide lossy-conversion guard was incomplete or clipped: ${JSON.stringify(wideConversion)}`);
            if (process.env.BPB_VERIFY_EDITOR_CONVERSION_SCREENSHOT) {
                await editorPage.locator('#bpb-report-editor').screenshot({
                    path: process.env.BPB_VERIFY_EDITOR_CONVERSION_SCREENSHOT,
                });
            }
            const guardViewport = editorPage.viewportSize();
            await editorPage.setViewportSize({ width: 390, height: 760 });
            const narrowConversion = await readConversionLayout();
            check(narrowConversion?.mode === 'plain' && narrowConversion.visible
                && narrowConversion.withinEditor && narrowConversion.noOverlap
                && narrowConversion.noHorizontalOverflow && narrowConversion.actionVisible
                && narrowConversion.modeButtonsSingleLine && narrowConversion.withinViewport
                && narrowConversion.modeButtonsWithinViewport,
            `the narrow lossy-conversion guard was clipped: ${JSON.stringify(narrowConversion)}`);
            if (process.env.BPB_VERIFY_EDITOR_CONVERSION_NARROW_SCREENSHOT) {
                await editorPage.locator('#bpb-report-editor').screenshot({
                    path: process.env.BPB_VERIFY_EDITOR_CONVERSION_NARROW_SCREENSHOT,
                });
            }
            if (guardViewport) await editorPage.setViewportSize(guardViewport!);
            await editorPage.getByRole('button', { name: 'Markdown', exact: true }).click();
            check(await editorPage.locator('#bpb-report-editor').getAttribute('data-mode') === 'plain',
                'a Markdown mode click bypassed the lossy-conversion action');
            await editorPage.getByRole('button', { name: 'Convert anyway', exact: true }).click();
            check(await editorPage.locator('#bpb-report-editor').getAttribute('data-mode') === 'markdown',
                'the explicit lossy-conversion action did not enter the requested mode');

            // The remainder of the deep editor verifier intentionally starts
            // from the fixture's empty report.
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            await editorPage.locator('#JournalText').fill('');
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();

            const nativeHidden = await editorPage.evaluate(() => {
                const textarea = (document.getElementById('JournalText') as PageElement | null);
                return getComputedStyle(textarea!).display === 'none' && !!textarea!.form;
            });
            check(nativeHidden, 'the native textarea should be hidden but still inside the form');

            // Document-relative: focusing the panel's first control can scroll
            // the page a pixel, and a viewport-relative reading would report
            // that as the writing surface having moved.
            const surfaceTopBeforePanel = await editorPage.evaluate(() =>
                (document.querySelector<PageElement>('#bpb-report-editor .bpb-re-surface')
                    ?.getBoundingClientRect().top as number) + scrollY);

            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Insert image', exact: true
            }).click();
            const imageHostingHelp = await editorPage.evaluate(() => {
                const box = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-imagebox');
                // The last help line is the one about pasted links; the first
                // explains the upload action above it.
                const hints = box ? [...box.querySelectorAll<PageElement>('.bpb-re-image-hosting')] : [];
                const hint = hints[hints.length - 1];
                const controls = box ? [...box.querySelectorAll<PageElement>('input, button')]
                    .filter(control => !hint?.contains(control)) : [];
                const hintRect = hint?.getBoundingClientRect();
                const controlRects = controls.map(control => control.getBoundingClientRect());
                return box && hint && hintRect && controlRects.length ? {
                    visible: getComputedStyle(box!).display !== 'none',
                    belowControls: hintRect.top >= Math.max(...controlRects.map(rect => rect.bottom)),
                    photoActions: [...box.querySelectorAll<PageElement>('.bpb-re-photo-launch')]
                        .map(button => button.textContent),
                    links: [...hint.querySelectorAll<PageElement>('a')].map(link => ({
                        label: link.textContent,
                        href: link.href,
                        target: link.target,
                        rel: link.rel
                    }))
                } : null;
            });
            check(imageHostingHelp?.visible && imageHostingHelp.belowControls,
                `image-hosting help was not visible below the image controls (state=${
                    JSON.stringify(imageHostingHelp)})`);
            // One action, not two: the page it opens has its own Editor and
            // Library tabs, so offering both here asked the user to understand
            // the implementation before they could choose.
            check(JSON.stringify(imageHostingHelp?.photoActions)
                === JSON.stringify(['Open Photo Topos…']),
            `the integrated photo-editor action was missing (state=${JSON.stringify(imageHostingHelp)})`);
            check(JSON.stringify(imageHostingHelp?.links) === JSON.stringify([
                {
                    label: 'Peakbagger Photos',
                    href: 'https://www.peakbagger.com/climber/photo.aspx',
                    target: '_blank',
                    rel: 'noopener noreferrer'
                },
                {
                    label: 'Imgur',
                    href: 'https://imgur.com/upload',
                    target: '_blank',
                    rel: 'noopener noreferrer'
                },
                {
                    label: 'ImgBB',
                    href: 'https://imgbb.com/',
                    target: '_blank',
                    rel: 'noopener noreferrer'
                }
            ]), `image-hosting help links were incomplete or unsafe (state=${
                JSON.stringify(imageHostingHelp)})`);
            const contextualPanelLayout = await editorPage.evaluate(before => {
                const editor = (document.getElementById('bpb-report-editor') as PageElement | null);
                const toolbar = editor?.querySelector<PageElement>('.bpb-re-toolbar');
                const surface = editor?.querySelector<PageElement>('.bpb-re-surface');
                const box = editor?.querySelector<PageElement>('.bpb-re-imagebox');
                const toolbarRect = toolbar?.getBoundingClientRect();
                const surfaceRect = surface?.getBoundingClientRect();
                const boxRect = box?.getBoundingClientRect();
                return toolbarRect && surfaceRect && boxRect ? {
                    surfaceDelta: surfaceRect.top + scrollY - before,
                    overlay: getComputedStyle(box!).position === 'static'
                        ? getComputedStyle(editor!.querySelector<PageElement>('.bpb-re-contextual')!).position
                        : getComputedStyle(box!).position,
                    panelEndsAtToolbar: Math.abs(boxRect.bottom - toolbarRect.top) <= 1,
                    panelClearsSurface: boxRect.bottom <= toolbarRect.top
                        && toolbarRect.bottom <= surfaceRect.top
                } : null;
            }, surfaceTopBeforePanel);
            check(Math.abs(contextualPanelLayout?.surfaceDelta ?? Infinity) <= 0.5
                && contextualPanelLayout!.overlay === 'absolute'
                && contextualPanelLayout!.panelEndsAtToolbar
                && contextualPanelLayout!.panelClearsSurface,
            `opening the image panel moved or covered the writing surface (layout=${
                JSON.stringify(contextualPanelLayout)})`);
            if (process.env.BPB_VERIFY_EDITOR_PANEL_SCREENSHOT) {
                const editorBox = await editorPage.locator('#bpb-report-editor').boundingBox();
                const panelBox = await editorPage.locator('.bpb-re-imagebox').boundingBox();
                if (editorBox && panelBox) {
                    const left = Math.min(editorBox.x, panelBox.x);
                    const top = Math.max(0, Math.min(editorBox.y, panelBox.y) - 8);
                    const right = Math.max(editorBox.x + editorBox.width, panelBox.x + panelBox.width);
                    const bottom = Math.max(editorBox.y + 140, panelBox.y + panelBox.height) + 8;
                    await editorPage.screenshot({
                        path: process.env.BPB_VERIFY_EDITOR_PANEL_SCREENSHOT,
                        clip: { x: left, y: top, width: right - left, height: bottom - top }
                    });
                }
            }
            await editorPage.setViewportSize({ width: 520, height: 760 });
            await editorPage.evaluate(() => { document.body.style.fontSize = '200%'; });
            await editorPage.locator('.bpb-re-imagebox .bpb-re-linkapply').click();
            const imageErrorState = await editorPage.locator('[aria-label="Image URL (HTTPS)"]')
                .evaluate(input => {
                    const error = document.getElementById(input.getAttribute('aria-errormessage')!);
                    const box = input.closest<PageElement>('.bpb-re-imagebox');
                    const boxRect = box?.getBoundingClientRect();
                    const errorRect = error?.getBoundingClientRect();
                    const style = getComputedStyle(input);
                    return {
                        theme: document.documentElement.getAttribute('data-bpb-theme'),
                        invalid: input.getAttribute('aria-invalid'),
                        focused: document.activeElement === input,
                        errorRole: error?.getAttribute('role'),
                        errorText: error?.textContent || '',
                        errorWrapsInside: Boolean(boxRect && errorRect)
                            && errorRect!.left >= boxRect!.left - 1
                            && errorRect!.right <= boxRect!.right + 1
                            && errorRect!.bottom <= boxRect!.bottom + 1,
                        panelOverflow: box!.scrollWidth > box!.clientWidth,
                        outlineStyle: style.outlineStyle,
                        outlineWidth: style.outlineWidth,
                        outlineOffset: style.outlineOffset,
                    };
                });
            check(imageErrorState.theme === editorTheme
                && imageErrorState.invalid === 'true' && imageErrorState.focused
                && imageErrorState.errorRole === 'alert'
                && imageErrorState.errorText === 'Enter an image URL.'
                && imageErrorState.errorWrapsInside && !imageErrorState.panelOverflow
                && imageErrorState.outlineStyle === 'solid'
                && imageErrorState.outlineWidth === '2px'
                && imageErrorState.outlineOffset === '2px',
            `the dark 200%-text image error was inaccessible or clipped: ${JSON.stringify(imageErrorState)}`);
            await editorPage.locator('[aria-label="Image URL (HTTPS)"]').fill('https://example.com/signed?token=1');
            const correctedImageState = await editorPage.locator('[aria-label="Image URL (HTTPS)"]')
                .evaluate(input => ({
                    invalid: input.hasAttribute('aria-invalid'),
                    errorRelation: input.hasAttribute('aria-errormessage'),
                    errorHidden: (document.getElementById('bpb-re-image-error') as PageElement | null)?.hidden,
                }));
            check(!correctedImageState.invalid && !correctedImageState.errorRelation
                && correctedImageState.errorHidden,
            `the corrected image field retained stale error semantics: ${JSON.stringify(correctedImageState)}`);
            await editorPage.evaluate(() => { document.body.style.fontSize = ''; });
            await editorPage.setViewportSize(verificationViewport!);
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Insert image', exact: true
            }).click();
            const imageDismissed = await editorPage.locator('.bpb-re-imagebox').evaluate((box: HTMLElement) => box.hidden);
            check(imageDismissed, 'clicking Insert image again did not dismiss its panel');
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Link (Ctrl/Cmd+K)', exact: true
            }).click();
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Link (Ctrl/Cmd+K)', exact: true
            }).click();
            const linkDismissed = await editorPage.locator('.bpb-re-linkbox').evaluate((box: HTMLElement) => box.hidden);
            check(linkDismissed, 'clicking Link again did not dismiss its panel');
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'More formats', exact: true
            }).click();
            const paletteState = await editorPage.evaluate(() => {
                const swatches = [...document.querySelectorAll(
                    '#bpb-report-editor .bpb-re-swatch[data-color]')];
                const backgrounds = swatches.map(swatch => getComputedStyle(swatch!).backgroundColor);
                return {
                    theme: document.documentElement.getAttribute('data-bpb-theme'),
                    count: swatches.length,
                    backgrounds,
                    distinct: new Set(backgrounds).size
                };
            });
            check(paletteState.theme !== 'dark'
                || (paletteState.count === 7 && paletteState.distinct === 7),
            `the dark report color palette did not retain seven distinct swatches: ${
                JSON.stringify(paletteState)}`);
            if (process.env.BPB_VERIFY_EDITOR_PALETTE_SCREENSHOT) {
                const editorBox = await editorPage.locator('#bpb-report-editor').boundingBox();
                const paletteBox = await editorPage.locator('.bpb-re-morebox').boundingBox();
                if (editorBox && paletteBox) {
                    const left = Math.min(editorBox.x, paletteBox.x);
                    const top = Math.max(0, Math.min(editorBox.y, paletteBox.y) - 8);
                    const right = Math.max(editorBox.x + editorBox.width, paletteBox.x + paletteBox.width);
                    const bottom = Math.min(editorBox.y + 150, paletteBox.y + paletteBox.height + 8);
                    await editorPage.screenshot({
                        path: process.env.BPB_VERIFY_EDITOR_PALETTE_SCREENSHOT,
                        clip: { x: left, y: top, width: right - left, height: bottom - top }
                    });
                }
            }
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'More formats', exact: true
            }).click();
            if (process.env.BPB_VERIFY_EDITOR_IMAGE_SCREENSHOT) {
                await editorPage.locator('#bpb-report-editor').screenshot({
                    path: process.env.BPB_VERIFY_EDITOR_IMAGE_SCREENSHOT
                });
            }

            const mountainUrl = 'https://better-peakbagger.test/showcase-alpine-ridge.png';
            const mountain = await readFile(path.join(root, 'store-assets', 'showcase-trip-report-mountain.png'));
            await editorPage.route(mountainUrl, route => route.fulfill({
                contentType: 'image/png',
                body: mountain
            }));
            const videoUrl = 'https://better-peakbagger.test/showcase-activity.mp4';
            const video: PageResult = await readFile(path.join(root, 'store-assets', 'showcase-activity-capture.mp4'));
            await editorPage.route(videoUrl, route => route.fulfill({
                contentType: 'video/mp4',
                body: video
            }));
            const youtubeUrl = 'https://www.youtube.com/embed/aqz-KE-bpKQ';
            await editorPage.route(youtubeUrl, route => route.fulfill({
                contentType: 'text/html',
                body: '<!doctype html><title>YouTube fixture</title><p>YouTube fixture</p>'
            }));

            // A selected Rich image exposes one restrained corner handle. A
            // real pointer drag and keyboard adjustment must both persist the
            // resized dimensions through the shipped TipTap → JournalText path.
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            await editorPage.locator('#JournalText').fill(
                'First[br/]line[br/][br/]Second paragraph.');
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();
            const naturalBreakRichHtml = await editorPage.locator(
                '#bpb-report-editor .bpb-re-surface').innerHTML();
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            const naturalBreakSource = await editorPage.locator('#JournalText').inputValue();
            check(naturalBreakSource === 'First\nline\n\nSecond paragraph.'
                && /<p>First<br>line<\/p><p>Second paragraph\.<\/p>/.test(naturalBreakRichHtml),
            `Plain did not naturalize server break tags without changing Rich structure: ${
                JSON.stringify({ naturalBreakSource, naturalBreakRichHtml })}`);
            const plainBarLayout = await editorPage.evaluate(() => {
                const bar = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-bar');
                const hint = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-plain-hint');
                const modes = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-modes');
                const barRect = bar?.getBoundingClientRect();
                const hintRect = hint?.getBoundingClientRect();
                const modesRect = modes?.getBoundingClientRect();
                return bar && hint && modes && barRect && hintRect && modesRect ? {
                    hintInBar: hint.parentElement === bar,
                    centerDelta: Math.abs(
                        (hintRect.top + hintRect.height / 2) - (modesRect.top + modesRect.height / 2)),
                    barHeight: barRect.height,
                    modesHeight: modesRect.height
                } : null;
            });
            check(plainBarLayout?.hintInBar
                && plainBarLayout.centerDelta <= 1
                && plainBarLayout.barHeight <= plainBarLayout.modesHeight + 12,
            `the Plain syntax hint did not reuse the toolbar row (layout=${JSON.stringify(plainBarLayout)})`);
            if (process.env.BPB_VERIFY_EDITOR_PLAIN_SCREENSHOT) {
                const editorBox = await editorPage.locator('#bpb-report-editor').boundingBox();
                const textareaBox = await editorPage.locator('#JournalText').boundingBox();
                if (editorBox && textareaBox) {
                    const left = Math.min(editorBox.x, textareaBox.x);
                    const top = Math.min(editorBox.y, textareaBox.y);
                    const right = Math.max(editorBox.x + editorBox.width, textareaBox.x + textareaBox.width);
                    const bottom = Math.min(
                        Math.max(editorBox.y + editorBox.height, textareaBox.y + textareaBox.height),
                        top + 260);
                    await editorPage.screenshot({
                        path: process.env.BPB_VERIFY_EDITOR_PLAIN_SCREENSHOT,
                        clip: { x: left, y: top, width: right - left, height: bottom - top }
                    });
                }
            }
            await editorPage.locator('#JournalText').fill(
                `[img src="${mountainUrl}" alt="Alpine ridge" width="440"]`);
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();
            const richImage = editorPage.locator(
                '#bpb-report-editor .bpb-re-surface .bpb-re-image-resize img');
            const richImageLoaded = await editorPage.waitForFunction(() => {
                const image: PageResult = document.querySelector(
                    '#bpb-report-editor .bpb-re-surface .bpb-re-image-resize img');
                return image?.complete && image.naturalWidth > 0;
            }, null, { timeout: 5000 }).then(() => true).catch(() => false);
            check(richImageLoaded, 'the Rich image-resize fixture did not load');
            if (richImageLoaded) {
                await richImage.click();
                const resizeHandle = editorPage.locator(
                    '#bpb-report-editor .bpb-re-surface [aria-label="Resize image"]');
                const handleReady = await editorPage.waitForFunction(() => {
                    const handle = document.querySelector(
                        '#bpb-report-editor .bpb-re-surface [aria-label="Resize image"]');
                    if (!handle) return false;
                    const style = getComputedStyle(handle);
                    return style.opacity === '1' && style.pointerEvents === 'auto';
                }, null, { timeout: 3000 }).then(() => true).catch(() => false);
                check(handleReady, 'selecting a Rich image did not reveal its resize handle');
                if (handleReady) await verifyMediaResizeAppearance(editorPage, resizeHandle);
                const resizeGeometry: PageResult = handleReady ? await editorPage.evaluate(() => {
                    const media = document.querySelector<PageElement>('.bpb-re-image-resize img');
                    const handle = document.querySelector<PageElement>('[aria-label="Resize image"]');
                    const mediaRect = media?.getBoundingClientRect();
                    const handleRect = handle?.getBoundingClientRect();
                    return mediaRect && handleRect ? {
                        width: handleRect.width,
                        height: handleRect.height,
                        belowNativeControls: handleRect.top >= mediaRect.bottom - 1,
                        touchAction: getComputedStyle(handle!).touchAction,
                    } : null;
                }) : null;
                check(resizeGeometry?.width >= 43.5 && (resizeGeometry?.height as number) >= 43.5
                    && resizeGeometry!.belowNativeControls && resizeGeometry!.touchAction === 'none',
                `the Rich image resize target was undersized or covered the image: ${JSON.stringify(resizeGeometry)}`);

                if (handleReady && process.env.BPB_VERIFY_EDITOR_RESIZE_SCREENSHOT) {
                    await editorPage.locator('#bpb-report-editor').screenshot({
                        path: process.env.BPB_VERIFY_EDITOR_RESIZE_SCREENSHOT
                    });
                }

                const box = handleReady ? await resizeHandle.boundingBox() : null;
                if (box) {
                    const startX = box.x + box.width / 2;
                    const startY = box.y + box.height / 2;
                    await editorPage.mouse.move(startX, startY);
                    await editorPage.mouse.down();
                    await editorPage.mouse.move(startX - 100, startY - 60, { steps: 6 });
                    await editorPage.mouse.up();
                }

                const pointerResize = await editorPage.waitForFunction(() => {
                    const source = (document.getElementById('JournalText') as PageElement | null)!.value;
                    const width = Number(/\bwidth="(\d+)"/.exec(source)?.[1]);
                    const height = Number(/\bheight="(\d+)"/.exec(source)?.[1]);
                    return width < 440 && width >= 64 && height >= 40 ? { width, height, source } : null;
                }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
                check(pointerResize && pointerResize.width >= 330 && pointerResize.width <= 350
                    && pointerResize.height >= 195 && pointerResize.height <= 215,
                `dragging the Rich image did not persist a proportional resize (state=${JSON.stringify(pointerResize)})`);

                if (pointerResize) {
                    await resizeHandle.focus();
                    await editorPage.keyboard.press('ArrowRight');
                    const keyboardResize = await editorPage.waitForFunction(previous => {
                        const source = (document.getElementById('JournalText') as PageElement | null)!.value;
                        const width = Number(/\bwidth="(\d+)"/.exec(source)?.[1]);
                        return width === previous + 10 ? { width, source } : null;
                    }, pointerResize.width, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
                    check(keyboardResize?.width === pointerResize.width + 10,
                        `the focused resize handle ignored ArrowRight (state=${JSON.stringify(keyboardResize)})`);
                }
            }

            // Rich videos use the same bounded, aspect-locked resizing path
            // and must retain their dimensions through JournalText.
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            await editorPage.locator('#JournalText').fill(
                `[video src="${videoUrl}" width="320" height="180"][/video]`);
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();
            const richVideo = editorPage.locator(
                '#bpb-report-editor .bpb-re-surface .bpb-re-video-resize video');
            const richVideoLoaded = await editorPage.waitForFunction(() => {
                const video: PageResult = document.querySelector(
                    '#bpb-report-editor .bpb-re-surface .bpb-re-video-resize video');
                return video?.readyState >= 1 && video!.videoWidth > 0 && video!.videoHeight > 0;
            }, null, { timeout: 5000 }).then(() => true).catch(() => false);
            check(richVideoLoaded, 'the Rich video fixture did not load metadata');
            if (richVideoLoaded) {
                await richVideo.click();
                const resizeHandle = editorPage.locator(
                    '#bpb-report-editor .bpb-re-surface [aria-label="Resize video"]');
                const handleReady = await editorPage.waitForFunction(() => {
                    const handle = document.querySelector(
                        '#bpb-report-editor .bpb-re-surface [aria-label="Resize video"]');
                    if (!handle) return false;
                    const style = getComputedStyle(handle);
                    return style.opacity === '1' && style.pointerEvents === 'auto';
                }, null, { timeout: 3000 }).then(() => true).catch(() => false);
                check(handleReady, 'selecting a Rich video did not reveal its resize handle');
                if (handleReady) await verifyMediaResizeAppearance(editorPage, resizeHandle);
                const resizeGeometry: PageResult = handleReady ? await editorPage.evaluate(() => {
                    const media = document.querySelector<PageElement>('.bpb-re-video-resize video');
                    const handle = document.querySelector<PageElement>('[aria-label="Resize video"]');
                    const mediaRect = media?.getBoundingClientRect();
                    const handleRect = handle?.getBoundingClientRect();
                    return mediaRect && handleRect ? {
                        width: handleRect.width,
                        height: handleRect.height,
                        belowNativeControls: handleRect.top >= mediaRect.bottom - 1,
                        touchAction: getComputedStyle(handle!).touchAction,
                    } : null;
                }) : null;
                check(resizeGeometry?.width >= 43.5 && (resizeGeometry?.height as number) >= 43.5
                    && resizeGeometry!.belowNativeControls && resizeGeometry!.touchAction === 'none',
                `the Rich video resize target was undersized or covered native controls: ${JSON.stringify(resizeGeometry)}`);
                if (handleReady && process.env.BPB_VERIFY_EDITOR_VIDEO_SCREENSHOT) {
                    await editorPage.locator('#bpb-report-editor').screenshot({
                        path: process.env.BPB_VERIFY_EDITOR_VIDEO_SCREENSHOT
                    });
                }

                const box = handleReady ? await resizeHandle.boundingBox() : null;
                if (box) {
                    const startX = box.x + box.width / 2;
                    const startY = box.y + box.height / 2;
                    await editorPage.mouse.move(startX, startY);
                    await editorPage.mouse.down();
                    await editorPage.mouse.move(startX - 80, startY - 45, { steps: 6 });
                    await editorPage.mouse.up();
                }

                const pointerResize = await editorPage.waitForFunction(() => {
                    const source = (document.getElementById('JournalText') as PageElement | null)!.value;
                    const width = Number(/\bwidth="(\d+)"/.exec(source)?.[1]);
                    const height = Number(/\bheight="(\d+)"/.exec(source)?.[1]);
                    return width < 320 && width >= 230 && height >= 125
                        ? { width, height, source } : null;
                }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
                check(pointerResize && pointerResize.width >= 230 && pointerResize.width <= 250
                    && pointerResize.height >= 125 && pointerResize.height <= 145,
                `dragging the Rich video did not persist a proportional resize (state=${JSON.stringify(pointerResize)})`);

                if (pointerResize) {
                    await resizeHandle.focus();
                    await editorPage.keyboard.press('ArrowRight');
                    const keyboardResize = await editorPage.waitForFunction(previous => {
                        const source = (document.getElementById('JournalText') as PageElement | null)!.value;
                        const width = Number(/\bwidth="(\d+)"/.exec(source)?.[1]);
                        return width === previous + 10 ? { width, source } : null;
                    }, pointerResize.width, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
                    check(keyboardResize?.width === pointerResize.width + 10,
                        `the focused video resize handle ignored ArrowRight (state=${JSON.stringify(keyboardResize)})`);
                }
            }

            // YouTube is the sole iframe exception. Its Markdown preview and
            // Rich node view must use the canonical player URL and retain the
            // same bounded, aspect-locked resize behavior as native video.
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            await editorPage.locator('#JournalText').fill(
                `[iframe src="${youtubeUrl}" width="320" height="180"][/iframe]`);
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Markdown', exact: true
            }).click();
            const markdownYouTube = await editorPage.waitForFunction(expected => {
                const iframe = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-preview iframe');
                return iframe?.getAttribute('src') === expected ? {
                    src: iframe.getAttribute('src'),
                    title: iframe.getAttribute('title'),
                    referrerPolicy: iframe.getAttribute('referrerpolicy'),
                    allow: iframe.getAttribute('allow')
                } : null;
            }, youtubeUrl, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
            check(markdownYouTube?.src === youtubeUrl
                && markdownYouTube?.title === 'YouTube video'
                && markdownYouTube?.referrerPolicy === 'strict-origin-when-cross-origin'
                && markdownYouTube?.allow === 'accelerometer; encrypted-media; gyroscope; picture-in-picture',
            `Markdown did not render the canonical YouTube iframe (state=${JSON.stringify(markdownYouTube)})`);

            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();
            const richYouTubeReady = await editorPage.waitForFunction(expected => {
                const iframe = document.querySelector(
                    '#bpb-report-editor .bpb-re-surface .bpb-re-youtube-resize iframe');
                return iframe?.getAttribute('src') === expected
                    && iframe.getAttribute('title') === 'YouTube video'
                    && iframe.getAttribute('referrerpolicy') === 'strict-origin-when-cross-origin';
            }, youtubeUrl, { timeout: 5000 }).then(() => true).catch(() => false);
            check(richYouTubeReady, 'the Rich YouTube iframe did not render its canonical player URL');
            if (richYouTubeReady) {
                // Player clicks belong to YouTube. The editor-owned corner
                // affordance stays available without intercepting playback
                // controls inside the frame.
                const resizeHandle = editorPage.locator(
                    '#bpb-report-editor .bpb-re-surface [aria-label="Resize YouTube video"]');
                const handleReady = await editorPage.waitForFunction(() => {
                    const handle = document.querySelector(
                        '#bpb-report-editor .bpb-re-surface [aria-label="Resize YouTube video"]');
                    if (!handle) return false;
                    const style = getComputedStyle(handle);
                    return style.opacity === '1' && style.pointerEvents === 'auto';
                }, null, { timeout: 3000 }).then(() => true).catch(() => false);
                check(handleReady, 'the Rich YouTube iframe did not expose its resize handle');
                if (handleReady) await verifyMediaResizeAppearance(editorPage, resizeHandle);
                const resizeGeometry: PageResult = handleReady ? await editorPage.evaluate(() => {
                    const media = document.querySelector<PageElement>('.bpb-re-youtube-resize iframe');
                    const handle = document.querySelector<PageElement>('[aria-label="Resize YouTube video"]');
                    const mediaRect = media?.getBoundingClientRect();
                    const handleRect = handle?.getBoundingClientRect();
                    return mediaRect && handleRect ? {
                        width: handleRect.width,
                        height: handleRect.height,
                        belowNativeControls: handleRect.top >= mediaRect.bottom - 1,
                        touchAction: getComputedStyle(handle!).touchAction,
                    } : null;
                }) : null;
                check(resizeGeometry?.width >= 43.5 && (resizeGeometry?.height as number) >= 43.5
                    && resizeGeometry!.belowNativeControls && resizeGeometry!.touchAction === 'none',
                `the Rich YouTube resize target was undersized or covered player controls: ${JSON.stringify(resizeGeometry)}`);
                if (handleReady && process.env.BPB_VERIFY_EDITOR_YOUTUBE_SCREENSHOT) {
                    await editorPage.locator('#bpb-report-editor').screenshot({
                        path: process.env.BPB_VERIFY_EDITOR_YOUTUBE_SCREENSHOT
                    });
                }

                const box = handleReady ? await resizeHandle.boundingBox() : null;
                if (box) {
                    const startX = box.x + box.width / 2;
                    const startY = box.y + box.height / 2;
                    await editorPage.mouse.move(startX, startY);
                    await editorPage.mouse.down();
                    await editorPage.mouse.move(startX - 80, startY - 45, { steps: 6 });
                    await editorPage.mouse.up();
                }

                const pointerResize = await editorPage.waitForFunction(() => {
                    const source = (document.getElementById('JournalText') as PageElement | null)!.value;
                    const width = Number(/\bwidth="(\d+)"/.exec(source)?.[1]);
                    const height = Number(/\bheight="(\d+)"/.exec(source)?.[1]);
                    return width < 320 && width >= 230 && height >= 125
                        ? { width, height, source } : null;
                }, null, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
                const youtubeResizeState = pointerResize ? null : await editorPage.evaluate(() => {
                    const iframe = document.querySelector<PageElement>('.bpb-re-youtube-resize iframe');
                    const container = document.querySelector<PageElement>('.bpb-re-youtube-resize');
                    return { source: (document.getElementById('JournalText') as PageElement | null)!.value,
                        style: iframe && { width: iframe.style.width, height: iframe.style.height },
                        iframe: iframe?.getBoundingClientRect(),
                        resizeState: container?.dataset.resizeState };
                });
                check(pointerResize && pointerResize.width >= 230 && pointerResize.width <= 250
                    && pointerResize.height >= 125 && pointerResize.height <= 145,
                `dragging the Rich YouTube iframe did not persist a proportional resize (state=${
                    JSON.stringify(pointerResize || youtubeResizeState)})`);

                if (pointerResize) {
                    await resizeHandle.focus();
                    await editorPage.keyboard.press('ArrowRight');
                    const keyboardResize = await editorPage.waitForFunction(previous => {
                        const source = (document.getElementById('JournalText') as PageElement | null)!.value;
                        const width = Number(/\bwidth="(\d+)"/.exec(source)?.[1]);
                        return width === previous + 10 ? { width, source } : null;
                    }, pointerResize.width, { timeout: 5000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
                    check(keyboardResize?.width === pointerResize.width + 10,
                        `the focused YouTube resize handle ignored ArrowRight (state=${JSON.stringify(keyboardResize)})`);
                }
            }

            // Existing hex colors must survive the real TipTap/DOM boundary.
            // CSSOM exposes rgb(), so assert the raw color token that the
            // converter is required to preserve.
            const hexSource = 'Under [span style="color:#2471a3"]blue[/span] skies.';
            const hexMarkdown = 'Under <span style="color:#2471a3">blue</span> skies.';
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            await editorPage.locator('#JournalText').fill(hexSource);
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();
            const richHex = await editorPage.evaluate(() => {
                const span = document.querySelector<PageElement>('.bpb-re-surface span[style]');
                return span && {
                    text: span.textContent,
                    style: span.getAttribute('style'),
                    token: span.getAttribute('data-bpb-report-color')
                };
            });
            check(richHex?.text === 'blue' && richHex?.token === '#2471a3',
                `Rich mode did not preserve the raw hex color (state=${JSON.stringify(richHex)})`);

            await editorPage.locator('.bpb-re-surface').click();
            await editorPage.keyboard.press('End');
            await editorPage.keyboard.type(' Clear weather.');
            const richHexSynced = await editorPage.waitForFunction(expected =>
                (document.getElementById('JournalText') as PageElement | null)!.value === `${expected} Clear weather.`,
            hexSource, { timeout: 5000 }).then(() => true).catch(() => false);
            check(richHexSynced, `an unrelated Rich edit lost the hex color (value=${
                JSON.stringify(await editorPage.evaluate(() => (document.getElementById('JournalText') as PageElement | null)!.value))})`);

            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Markdown', exact: true
            }).click();
            const markdownHex = await editorPage.evaluate(() => ({
                source: [...document.querySelectorAll<PageElement>('.bpb-re-mdpane .cm-line')]
                    .map(line => line.textContent).join('\n'),
                previewStyle: document.querySelector<PageElement>('.bpb-re-preview span[style]')?.getAttribute('style')
            }));
            check(markdownHex.source === `${hexMarkdown} Clear weather.`
                && /#2471a3/i.test(markdownHex.previewStyle || ''),
            `Markdown mode lost the hex source or preview color (state=${JSON.stringify(markdownHex)})`);

            // Reset through Plain so the boundary scenario does not retain the
            // Markdown source from the preceding conversion check.
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            const linkBoundarySource = 'See [a href="https://example.com/route" target="_blank"]route[/a]';
            await editorPage.locator('#JournalText').fill(linkBoundarySource);
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();
            await editorPage.locator('.bpb-re-surface').click();
            await editorPage.keyboard.press('End');
            await editorPage.keyboard.type(', next');
            const linkBoundary = await editorPage.waitForFunction(expected => {
                const surface = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-surface');
                const link = surface?.querySelector<PageElement>('a');
                return (document.getElementById('JournalText') as PageElement | null)!.value === `${expected}, next`
                    && link?.textContent === 'route'
                    && link.nextSibling?.textContent === ', next';
            }, linkBoundarySource, { timeout: 5000 }).then(() => true).catch(() => false);
            check(linkBoundary, `typing after a Rich link extended the link boundary (value=${
                JSON.stringify(await editorPage.evaluate(() => (document.getElementById('JournalText') as PageElement | null)!.value))})`);

            // Leave the following real-typing scenario independent of the link
            // boundary assertion.
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Plain', exact: true
            }).click();
            await editorPage.locator('#JournalText').fill('');
            await editorPage.locator('#bpb-report-editor').getByRole('button', {
                name: 'Rich text', exact: true
            }).click();

            await editorPage.locator('.bpb-re-surface').click();
            await editorPage.keyboard.type('Summit day was ');
            await editorPage.keyboard.press(`${modifier}+b`);
            await editorPage.keyboard.type('windy');
            await editorPage.keyboard.press(`${modifier}+b`);
            await editorPage.keyboard.type('.');
            await editorPage.keyboard.press('Enter');
            await editorPage.keyboard.type('Second paragraph.');
            // "1. " at the start of a fresh paragraph is a markdown input rule
            // and must become a real ordered list, not literal text.
            await editorPage.keyboard.press('Enter');
            await editorPage.keyboard.type('1. rope');

            const synced = await editorPage.waitForFunction(() =>
                (document.getElementById('JournalText') as PageElement | null)!.value
                === 'Summit day was [b]windy[/b].\n\nSecond paragraph.\n\n[ol][li]rope[/li][/ol]',
            null, { timeout: 5000 })
                .then(() => true).catch(() => false);
            check(synced, `real typing + Ctrl/Cmd+B + the "1. " input rule did not sync bracket markup into JournalText (value=${
                JSON.stringify(await editorPage.evaluate(() => (document.getElementById('JournalText') as PageElement | null)!.value))})`);

            const listActive = await editorPage.evaluate(() =>
                document.querySelector<PageElement>('#bpb-report-editor [aria-label="Numbered list"]')
                    ?.getAttribute('aria-pressed'));
            check(listActive === 'true',
                `the toolbar did not track the caret's ordered list (aria-pressed=${JSON.stringify(listActive)})`);

            const savedStatus = await editorPage.waitForFunction(() =>
                /Draft saved on this device/.test(document.querySelector<PageElement>('.bpb-re-status')?.textContent || ''),
            null, { timeout: 5000 }).then(() => true).catch(() => false);
            check(savedStatus, 'the local-draft autosave status never appeared');

            await editorPage.locator('#bpb-report-editor').getByRole('button', { name: 'Markdown', exact: true }).click();
            const markdownValue = await editorPage.evaluate(() =>
                [...document.querySelectorAll<PageElement>('.bpb-re-mdpane .cm-line')]
                    .map(line => line.textContent).join('\n'));
            check(markdownValue === 'Summit day was **windy**.\n\nSecond paragraph.\n\n1. rope',
                `switching to markdown did not convert the content (value=${JSON.stringify(markdownValue)})`);

            // The split pane: source and live preview visible together, no tab
            // to click, and the preview already shows the saved rendering.
            const split = await editorPage.evaluate(() => {
                const source = document.querySelector<PageElement>('.bpb-re-mdpane .cm-editor');
                const preview = document.querySelector<PageElement>('.bpb-re-mdsplit .bpb-re-preview');
                if (!source || !preview) return null;
                const a = source.getBoundingClientRect();
                const b = preview.getBoundingClientRect();
                return {
                    bothVisible: a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0,
                    disjoint: b.left >= a.right - 1 || b.top >= a.bottom - 1,
                    previewHtml: preview.innerHTML
                };
            });
            check(split?.bothVisible === true && split?.disjoint === true,
                `markdown mode did not show source and live preview as a split (state=${JSON.stringify(split && { ...split, previewHtml: undefined })})`);
            check(/<b>windy<\/b>/.test(split?.previewHtml || '') && /<ol><li>rope<\/li><\/ol>/.test(split?.previewHtml || ''),
                `the live preview did not render the final formatting (html=${JSON.stringify(split?.previewHtml)})`);

            // Switching modes schedules a new autosave. The earlier Rich-text
            // save cannot prove that Markdown (including its source) is durable.
            // pagehide delivery is best-effort, so never race that write with reload.
            await editorPage.waitForFunction(() =>
                (document.getElementById('bpb-report-editor') as PageElement | null)?.dataset.mode === 'markdown'
                && /^Draft saved on this device/.test(document.querySelector<PageElement>('.bpb-re-status')?.textContent || ''),
            null, { timeout: 10000 });

            // A reload serves the pristine form again; the draft must be
            // offered back and restore into the mode it was written in.
            await editorPage.reload({ waitUntil: 'load' });
            const offered = await editorPage.locator('.bpb-re-draft').waitFor({ state: 'visible', timeout: 10000 })
                .then(() => true).catch(() => false);
            check(offered, 'a differing local draft was not offered after reload');
            if (offered) {
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Rich text', exact: true
                }).click();
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Insert image', exact: true
                }).click();
                const draftPanelLayout = await editorPage.evaluate(() => {
                    const draft = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-draft');
                    const panel = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-imagebox');
                    const draftRect = draft?.getBoundingClientRect();
                    const panelRect = panel?.getBoundingClientRect();
                    return draftRect && panelRect ? {
                        disjoint: panelRect.bottom <= draftRect.top + 1,
                        panelBottom: panelRect.bottom,
                        draftTop: draftRect.top
                    } : null;
                });
                check(draftPanelLayout?.disjoint,
                    `the image panel covered draft recovery actions (layout=${JSON.stringify(draftPanelLayout)})`);
                if (process.env.BPB_VERIFY_EDITOR_DRAFT_PANEL_SCREENSHOT) {
                    const editorBox = await editorPage.locator('#bpb-report-editor').boundingBox();
                    const panelBox = await editorPage.locator('.bpb-re-imagebox').boundingBox();
                    if (editorBox && panelBox) {
                        const left = Math.min(editorBox.x, panelBox.x);
                        const top = Math.max(0, panelBox.y - 8);
                        const right = Math.max(editorBox.x + editorBox.width, panelBox.x + panelBox.width);
                        const bottom = Math.min(editorBox.y + editorBox.height, editorBox.y + 180);
                        await editorPage.screenshot({
                            path: process.env.BPB_VERIFY_EDITOR_DRAFT_PANEL_SCREENSHOT,
                            clip: { x: left, y: top, width: right - left, height: bottom - top }
                        });
                    }
                }
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Insert image', exact: true
                }).click();
                await editorPage.locator('#bpb-report-editor').getByRole('button', { name: 'Restore draft', exact: true }).click();
                const restored = await editorPage.waitForFunction(() => {
                    const editor = (document.getElementById('bpb-report-editor') as PageElement | null);
                    const content = editor?.querySelector<PageElement>('.bpb-re-mdpane .cm-content');
                    const rect = content?.getBoundingClientRect();
                    const state = {
                        mode: editor?.dataset.mode,
                        value: (document.getElementById('JournalText') as PageElement | null)?.value,
                        markdownVisible: !!rect && rect.width > 0 && rect.height > 0,
                    };
                    return state.mode === 'markdown'
                        && state.value === 'Summit day was [b]windy[/b].\n\nSecond paragraph.\n\n[ol][li]rope[/li][/ol]'
                        && state.markdownVisible ? state : false;
                }, null, { timeout: 10000 }).then((handle: JSHandle) => handle.jsonValue()).catch(() => null);
                if (!restored) {
                    const state = await editorPage.evaluate(() => ({
                        mode: (document.getElementById('bpb-report-editor') as PageElement | null)?.dataset.mode,
                        value: (document.getElementById('JournalText') as PageElement | null)?.value,
                        status: document.querySelector<PageElement>('.bpb-re-status')?.textContent,
                        draftOffered: !document.querySelector<PageElement>('.bpb-re-draft')?.hidden,
                    }));
                    throw new Error(`restoring the draft did not reach a visible Markdown editor: ${JSON.stringify(state)}`);
                }
            }

            // Exercise the broader Marked-token pipeline through the real
            // manifest order, not just the unit-test loader: replace the
            // CodeMirror document with real keyboard input.
            await editorPage.locator('.bpb-re-mdpane .cm-content').click();
            await editorPage.keyboard.press(`${modifier}+a`);
            await editorPage.keyboard.insertText([
                '## Route notes',
                '',
                '> Windy ~~retreat~~.',
                '',
                '| Peak | Elev |',
                '| --- | ---: |',
                '| Baker | 10781 |',
                '',
                '`inline_code()`',
                '',
                `![Alpine ridge|300x180](${mountainUrl})`,
                '',
                `![Video](${mountainUrl})`,
                '',
                '---'
            ].join('\n'));
            const expandedSync = await editorPage.waitForFunction(imageUrl => {
                const value = (document.getElementById('JournalText') as PageElement | null)!.value;
                return value.includes('[h2]Route notes[/h2]')
                    && value.includes('[blockquote]Windy [s]retreat[/s].[/blockquote]')
                    && value.includes('[table border="1"]')
                    && value.includes('[code]inline_code()[/code]')
                    && value.includes(`[img src="${imageUrl}" alt="Alpine ridge" width="300" height="180"]`)
                    && value.includes(`[video src="${imageUrl}" controls preload="metadata" playsinline referrerpolicy="no-referrer"][/video]`)
                    && value.endsWith('[hr]');
            }, mountainUrl, { timeout: 5000 }).then(() => true).catch(() => false);
            check(expandedSync, `expanded Markdown did not reach JournalText (value=${
                JSON.stringify(await editorPage.evaluate(() => (document.getElementById('JournalText') as PageElement | null)!.value))})`);
            const expandedPreview = await editorPage.waitForFunction(() => {
                const preview = document.querySelector<PageElement>('.bpb-re-preview');
                const image = preview?.querySelector<PageElement>('img');
                const video = preview?.querySelector<PageElement>('video');
                return ['H2', 'BLOCKQUOTE', 'TABLE', 'S', 'CODE', 'HR']
                    .every(tag => preview && preview.querySelector<PageElement>(tag))
                    && image?.getAttribute('width') === '300'
                    && image?.getAttribute('height') === '180'
                    && video?.hasAttribute('controls')
                    && !video?.hasAttribute('autoplay');
            }, null, { timeout: 5000 }).then(() => true).catch(() => false);
            check(expandedPreview, 'the live preview omitted a supported semantic element');
            if (process.env.BPB_VERIFY_EDITOR_SCREENSHOT) {
                await editorPage.locator('#bpb-report-editor').screenshot({
                    path: process.env.BPB_VERIFY_EDITOR_SCREENSHOT
                });
            }
            if (process.env.BPB_VERIFY_EDITOR_PAGE_SCREENSHOT) {
                await editorPage.setViewportSize({ width: 1280, height: 800 });
                await editorPage.locator('#bpb-report-editor').scrollIntoViewIfNeeded();
                await editorPage.evaluate(() => {
                    const top = (document.getElementById('bpb-report-editor') as PageElement | null)!.getBoundingClientRect().top;
                    window.scrollBy(0, Math.max(0, top - 110));
                });
                await editorPage.screenshot({ path: process.env.BPB_VERIFY_EDITOR_PAGE_SCREENSHOT });
            }

            // The contextual table controls on the TipTap surface: insert a
            // table from the toolbar, then grow it by one row.
            await editorPage.locator('#bpb-report-editor').getByRole('button', { name: 'Rich text', exact: true }).click();
            const rowsBefore = await editorPage.evaluate(() =>
                ((document.getElementById('JournalText') as PageElement | null)!.value.match(/\[tr\]/g) || []).length);
            await editorPage.locator('#bpb-report-editor [aria-label="Insert table"]').click();
            const tableBarShown = await editorPage.locator('.bpb-re-tablebar').waitFor({ state: 'visible', timeout: 5000 })
                .then(() => true).catch(() => false);
            check(tableBarShown, 'inserting a table did not reveal the contextual table controls');
            const inserted = await editorPage.waitForFunction(before =>
                ((document.getElementById('JournalText') as PageElement | null)!.value.match(/\[tr\]/g) || []).length === before + 3,
            rowsBefore, { timeout: 5000 }).then(() => true).catch(() => false);
            check(inserted, `the toolbar table insert did not produce a 3-row table (value=${
                JSON.stringify(await editorPage.evaluate(() => (document.getElementById('JournalText') as PageElement | null)!.value.slice(0, 400)))})`);
            await editorPage.locator('#bpb-report-editor').getByRole('button', { name: 'Add row below', exact: true }).click();
            const grew = await editorPage.waitForFunction(before =>
                ((document.getElementById('JournalText') as PageElement | null)!.value.match(/\[tr\]/g) || []).length === before + 4,
            rowsBefore, { timeout: 5000 }).then(() => true).catch(() => false);
            check(grew, 'Add row below did not grow the table by one row');
            if (process.env.BPB_VERIFY_EDITOR_RICH_SCREENSHOT) {
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Rich text', exact: true
                }).click();
                await editorPage.locator('#bpb-report-editor').screenshot({
                    path: process.env.BPB_VERIFY_EDITOR_RICH_SCREENSHOT
                });
            }
            // Lists typed inside cells must survive the saved-value boundary,
            // Markdown edits, and reconstruction of the Rich document.
            const editorModes = editorPage.locator('#bpb-report-editor');
            const reportTabId = await reportOptionsPage!.evaluate(async url => {
                const tabs = (await chrome.tabs.query({})).filter(tab => tab.url === url);
                if (tabs.length !== 1) throw new Error('The report fixture tab is ambiguous');
                return tabs[0].id;
            }, editorUrl);
            await editorModes.getByRole('button', { name: 'Plain', exact: true }).click();
            await editorPage.locator('#JournalText').fill(
                '[table border="1"][tr][th]Names[/th][th]Directions[/th][/tr]'
                + '[tr][td][/td][td][/td][/tr][/table]');
            await editorModes.getByRole('button', { name: 'Rich text', exact: true }).click();
            await editorPage.locator('.bpb-re-surface td').nth(0).click();
            await waitForRichTableCellSelection(reportOptionsPage, reportTabId, 0);
            await editorPage.getByRole('button', { name: 'Bulleted list', exact: true }).click();
            await editorPage.keyboard.type('Standard TH');
            await editorPage.keyboard.press('Enter');
            await editorPage.keyboard.type('Outhouse TH');
            await editorPage.locator('.bpb-re-surface td').nth(1).click();
            await waitForRichTableCellSelection(reportOptionsPage, reportTabId, 1);
            await editorPage.getByRole('button', { name: 'Numbered list', exact: true }).click();
            await editorPage.keyboard.type('Park');
            await editorPage.keyboard.press('Enter');
            await editorPage.keyboard.type('Walk');
            const tableLists = '[table border="1"][tr][th]Names[/th][th]Directions[/th][/tr][tr]'
                + '[td][ul][li]Standard TH[/li][li]Outhouse TH[/li][/ul][/td]'
                + '[td][ol][li]Park[/li][li]Walk[/li][/ol][/td][/tr][/table]';
            await waitForRichTableInput(editorPage, { saved: tableLists, cells: [
                { bullets: ['Standard TH', 'Outhouse TH'], numbers: [] },
                { bullets: [], numbers: ['Park', 'Walk'] },
            ] });
            await editorModes.getByRole('button', { name: 'Markdown', exact: true }).click();
            const tableListsState = await editorPage.evaluate(() => ({
                saved: (document.getElementById('JournalText') as PageElement | null)!.value,
                source: [...document.querySelectorAll<PageElement>('.bpb-re-mdpane .cm-line')]
                    .map(line => line.textContent).join('\n'),
                bullets: document.querySelectorAll<PageElement>('.bpb-re-preview td > ul > li').length,
                numbers: document.querySelectorAll<PageElement>('.bpb-re-preview td > ol > li').length,
            }));
            assert.ok(tableListsState.saved === tableLists && tableListsState.bullets === 2
                && tableListsState.numbers === 2 && tableListsState.source.startsWith('<table'),
            `Rich table lists were lost on the way to Markdown: ${JSON.stringify(tableListsState)}`);
            if (process.env.BPB_VERIFY_EDITOR_TABLE_LIST_SCREENSHOT) {
                await editorModes.screenshot({ path: process.env.BPB_VERIFY_EDITOR_TABLE_LIST_SCREENSHOT });
            }
            if (process.env.BPB_VERIFY_EDITOR_TABLE_LIST_NARROW_SCREENSHOT) {
                await editorPage.setViewportSize({ width: 720, height: 900 });
                await editorModes.screenshot({ path: process.env.BPB_VERIFY_EDITOR_TABLE_LIST_NARROW_SCREENSHOT });
                await editorPage.setViewportSize(verificationViewport!);
            }
            await editorPage.locator('.bpb-re-mdpane .cm-content').click();
            await editorPage.keyboard.press(`${modifier}+a`);
            await editorPage.keyboard.insertText(tableListsState.source.replace('Standard TH', 'Lower TH'));
            await editorModes.getByRole('button', { name: 'Plain', exact: true }).click();
            assert.ok(await editorPage.locator('#JournalText').inputValue() === tableLists.replace('Standard TH', 'Lower TH'),
                'a Markdown table edit lost its lists before Plain/submission');
            await editorModes.getByRole('button', { name: 'Rich text', exact: true }).click();
            assert.ok(await editorPage.locator('.bpb-re-surface td > ul > li').count() === 2
                && await editorPage.locator('.bpb-re-surface td > ol > li').count() === 2,
            're-entering Rich did not reconstruct the saved table lists');
            if (process.env.BPB_VERIFY_EDITOR_TABLE_LIST_RICH_SCREENSHOT) {
                await editorModes.screenshot({ path: process.env.BPB_VERIFY_EDITOR_TABLE_LIST_RICH_SCREENSHOT });
            }
            // A store capture must come from the shipped editor, not a drawn
            // facsimile. These opt-in frames use the real rich and Markdown
            // conversion paths, with an intercepted local mountain image so
            // the capture remains offline and repeatable.
            const richShowcasePath = process.env.BPB_VERIFY_EDITOR_SHOWCASE_RICH_SCREENSHOT;
            const markdownShowcasePath = process.env.BPB_VERIFY_EDITOR_SHOWCASE_MARKDOWN_SCREENSHOT;
            if (richShowcasePath || markdownShowcasePath) {
                const richSource = [
                    '[h2]Alpine dawn[/h2]',
                    '',
                    'The ridge caught the first light as the valley filled with cloud.',
                    '',
                    `[img src="${mountainUrl}" alt="Sunrise over an alpine ridge" width="440"]`,
                    '',
                    '[b]Route notes:[/b] Dry rock, shaded snow, and a calm descent.'
                ].join('\n');
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Plain', exact: true
                }).click();
                await editorPage.locator('#JournalText').fill(richSource);
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Rich text', exact: true
                }).click();
                const richImageLoaded = await editorPage.waitForFunction(() => {
                    const image = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-image-resize img');
                    return image?.complete && image.naturalWidth > 0;
                }, null, { timeout: 5000 }).then(() => true).catch(() => false);
                check(richImageLoaded, 'the rich-text showcase image did not load');
                if (richShowcasePath) {
                    await editorPage.locator('#bpb-report-editor').screenshot({ path: richShowcasePath });
                }
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Plain', exact: true
                }).click();
                await editorPage.locator('#JournalText').fill('');
                await editorPage.locator('#bpb-report-editor').getByRole('button', {
                    name: 'Markdown', exact: true
                }).click();
                await editorPage.locator('#bpb-report-editor .cm-content').click();
                await editorPage.keyboard.insertText([
                    '## Alpine dawn',
                    '',
                    'The ridge caught the first light as the valley filled with cloud.',
                    '',
                    `![Sunrise over an alpine ridge](${mountainUrl})`,
                    '',
                    '**Route notes:** Dry rock, shaded snow, and a calm descent.'
                ].join('\n'));
                const markdownImageLoaded = await editorPage.waitForFunction(() => {
                    const image = document.querySelector<PageElement>('#bpb-report-editor .bpb-re-preview img');
                    return image?.complete && image.naturalWidth > 0;
                }, null, { timeout: 5000 }).then(() => true).catch(() => false);
                check(markdownImageLoaded, 'the Markdown showcase image preview did not load');
                if (markdownShowcasePath) {
                    await editorPage.locator('#bpb-report-editor').screenshot({ path: markdownShowcasePath });
                }
            }
            check(editorErrors.length === 0, `the editor page threw: ${JSON.stringify(editorErrors)}`);
        }
        await editorPage.close();
        await reportOptionsPage?.close();
    }

    // --- Real draft-tab handoff --------------------------------------------
    // Seed only the private post-capture state. The worker still owns tab
    // creation/grouping, identity registration, sender validation, file
    // assignment, and exactly-once Preview. The native toolbar activeTab grant
    // remains a manual release boundary.
    if (extensionId) {
        const sourcePage = await context.newPage();
        const sourceUrl = `https://www.peakbagger.com:${port}/climber/ascent.aspx?aid=handoff-source`;
        await sourcePage.goto(sourceUrl, { waitUntil: 'load' });
        const controlPage = await context.newPage();
        await controlPage.goto(`chrome-extension://${extensionId}/popup/popup.html`);
        const seeded = await controlPage.evaluate(async ({ sourceUrl }) => {
            const [sourceTab] = (await chrome.tabs.query({})).filter(tab => tab.url === sourceUrl);
            if (!sourceTab) return { error: 'source tab not found' };
            return { sourceTabId: sourceTab.id };
        }, { sourceUrl });
        check(Number.isInteger(seeded.sourceTabId),
            `the Chrome draft source tab identity was unavailable: ${JSON.stringify(seeded)}`);
        if (Number.isInteger(seeded.sourceTabId)) {
            const job = createSyntheticCaptureJob(seeded.sourceTabId);
            const payload = createSyntheticCapturePayload(job);
            const opened: PageResult = await controlPage.evaluate(async ({ sourceTabId, job, payload }) => {
                await chrome.storage.session.set({
                    bpbCaptureJobs: { [sourceTabId as number]: job },
                    bpbDraftTabs: {},
                    [payload.key]: payload.value,
                });
                const reply = await chrome.runtime.sendMessage({
                    type: 'CAPTURE_OPEN_DRAFTS',
                    tabId: sourceTabId,
                    selectedIds: [2829]
                });
                if (!reply?.tabIds?.length) return { reply };
                return { reply };
            }, { sourceTabId: seeded.sourceTabId, job, payload });
            const draftTabId = opened.reply?.tabIds?.[0];
            if (Number.isInteger(draftTabId)) {
                try {
                    opened.tab = await waitForCondition(() => controlPage.evaluate(
                        async ({ draftTabId, requireGroup }) => {
                            const tab = await chrome.tabs.get(draftTabId);
                            const url = tab.pendingUrl || tab.url || '';
                            const identityReady = /peakbagger\.com\/climber\/ascentedit\.aspx\?pid=2829&cid=900001/i.test(url);
                            const groupReady = !requireGroup || Number(tab.groupId) >= 0;
                            return identityReady && groupReady ? tab : null;
                        },
                        { draftTabId, requireGroup: !opened.reply?.groupWarning },
                    ), {
                        description: 'the Chrome worker to create and group the identity-bound draft tab',
                        timeoutMs: 15_000,
                    });
                } catch (error) {
                    opened.waitError = (error as Error).message;
                    opened.tab = await controlPage.evaluate(async tabId =>
                        chrome.tabs.get(tabId), draftTabId).catch(readError => ({ error: String(readError) }));
                }
            }
            check(Number.isInteger(draftTabId)
                && /peakbagger\.com\/climber\/ascentedit\.aspx\?pid=2829&cid=900001/i.test(
                    opened.tab?.pendingUrl || opened.tab?.url || ''),
            `the Chrome worker did not create an identity-bound draft tab: ${JSON.stringify(opened)}`);
            check(opened.reply?.groupWarning || Number(opened.tab?.groupId) >= 0,
                `the Chrome draft tab was neither grouped nor reported honestly: ${JSON.stringify(opened)}`);

            if (Number.isInteger(draftTabId)) {
                const wrongUrl = `https://www.peakbagger.com:${port}/climber/ascentedit.aspx?pid=999&cid=900001`;
                await controlPage.evaluate(({ draftTabId, wrongUrl }) =>
                    chrome.tabs.update(draftTabId, { url: wrongUrl }), { draftTabId, wrongUrl });
                const draftPage = await waitForCondition(() =>
                    context.pages().find((page: Page) => page.url() === wrongUrl), {
                    description: 'the Chrome draft tab to reach the wrong-identity fixture'
                });
                const mismatch = await draftPage.locator('#bpb-draft-banner').waitFor({
                    state: 'visible', timeout: 10000
                }).then(() => draftPage.locator('#bpb-draft-banner').textContent()).catch(() => null);
                check(/does not match its prepared ascent draft/.test(mismatch || '')
                    && fixture!.requests.previewPosts === 0,
                `the Chrome worker accepted the wrong peak identity: ${JSON.stringify({ mismatch, requests: fixture!.requests })}`);

                const correctUrl = `https://www.peakbagger.com:${port}/climber/ascentedit.aspx?pid=2829&cid=900001`;
                await draftPage.goto(correctUrl, { waitUntil: 'load' });
                try {
                    await waitForCondition(() => fixture.requests.previewPosts === 1, {
                        description: 'the Chrome draft GPS Preview POST',
                        timeoutMs: 15_000
                    });
                } catch (error) {
                    const pageState = await draftPage.evaluate(() => ({
                        url: location.href,
                        banner: (document.getElementById('bpb-draft-banner') as PageElement | null)?.textContent || null,
                        date: (document.getElementById('DateText') as PageElement | null)?.value || null,
                        files: (document.getElementById('GPXUpload') as PageElement | null)?.files?.length ?? null,
                        preview: (document.getElementById('GPXPreview') as PageElement | null)?.value || null
                    })).catch((readError: unknown) => ({ error: String(readError) }));
                    const privateState: PageResult = await controlPage.evaluate(async ({ sourceTabId, draftTabId }) => {
                        const values = await chrome.storage.session.get<StoredRecords>(['bpbCaptureJobs', 'bpbDraftTabs']);
                        return {
                            job: values.bpbCaptureJobs?.[sourceTabId as number] || null,
                            draft: values.bpbDraftTabs?.[draftTabId as number] || null
                        };
                    }, { sourceTabId: seeded.sourceTabId, draftTabId });
                    throw new Error(`Chrome draft Preview did not submit: ${JSON.stringify({
                        requests: fixture!.requests, pageState, privateState
                    })}`, { cause: error });
                }
                await draftPage.waitForFunction(() =>
                    /Preview is ready/.test((document.getElementById('bpb-draft-banner') as PageElement | null)?.textContent || ''),
                null, { timeout: 10000 });
                check(fixture!.requests.previewPosts === 1
                    && fixture!.requests.savePosts === 0
                    && (fixture!.requests as PageResult).lastPreview?.attachedGpx
                    && (fixture!.requests as PageResult).lastPreview?.dateFilled
                    && (fixture!.requests as PageResult).lastPreview?.suffixBlank,
                `the Chrome draft handoff did not attach/fill/Preview exactly once: ${JSON.stringify(fixture!.requests)}`);

                const privateState: PageResult = await controlPage.evaluate(async ({ sourceTabId, draftTabId, payloadKey }) => {
                    const values = await chrome.storage.session.get<StoredRecords>([
                        'bpbCaptureJobs', 'bpbDraftTabs', payloadKey,
                    ]);
                    return {
                        job: values.bpbCaptureJobs?.[sourceTabId as number] || null,
                        draft: values.bpbDraftTabs?.[draftTabId as number] || null,
                        payload: values[payloadKey],
                    };
                }, { sourceTabId: seeded.sourceTabId, draftTabId, payloadKey: payload.key });
                check(privateState.job?.phase === 'previewed'
                    && privateState.job?.payloadKey === undefined
                    && privateState.payload === undefined
                    && privateState.draft?.complete === true
                    && privateState.draft?.previewStarted === true,
                `the Chrome worker did not complete the exactly-once handoff: ${JSON.stringify(privateState)}`);
                await draftPage.close();
            }
        }
        await controlPage.close();
        await sourcePage.close();
    }
    await verifyTerminalAnalyzerFailures();
    const signedOutOptions = await context.newPage();
    await signedOutOptions.goto(`chrome-extension://${extensionId}/options/options.html`);
    const signedOutPage = await context.newPage();
    await verifySignedOutExtension({
        configure: (source: string) => signedOutOptions.evaluate(prepareSignedOut, source),
        navigate: () => signedOutPage.goto(`https://www.peakbagger.com:${port}/Peak.aspx?pid=2296&signed-out=1`),
        evaluate: (fn: () => unknown) => signedOutPage.evaluate(fn),
        wait: (fn: () => unknown) => signedOutPage.waitForFunction(fn),
        press: (selector: string, key: string) => signedOutPage.locator(selector).press(key),
        readFavorites: () => signedOutOptions.evaluate(async () => (await chrome.storage.local.get<StoredRecords>('bpbFavoriteClimbers')).bpbFavoriteClimbers.entries),
        requests: fixture!.requests,
    });
    await signedOutPage.close();
    await signedOutOptions.close();
} catch (error) {
    primaryError = error;
}
if (primaryError && failures.length) {
    console.error('Checks that failed before the terminal error:');
    for (const failure of failures) console.error(`  - ${failure}`);
}
if (primaryError || failures.length) await (retainBrowserFailure as PageResult)({
    context, fixtureOrigin: `https://www.peakbagger.com:${port}`, requests: requestEvidence,
});
await resources.dispose(primaryError as never);

if (failures.length) {
    console.error('Real-extension verification FAILED:');
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
}
console.log(JSON.stringify({
    verification: 'extension', browser: 'chromium', version: context!.browser()?.version() || 'unknown',
    hidden: true, viewport: verificationViewport, bfcache: chromeBfcacheResult,
    teardown: 'passed',
}));
