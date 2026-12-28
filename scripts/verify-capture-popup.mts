/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hidden browser layout gate for capture failure and recovery states. It uses
// real Chrome action popup for intrinsic sizing, then the shipped popup bundle
// and styles with a narrow browser-API mock for recovery-state layout. Hidden
// checks do not establish visible popup chrome, dismissal, or focus.

/* eslint-disable @typescript-eslint/no-shadow -- page-world callbacks take the outer value as their serialized argument under its own name. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, firefox } from 'playwright';
import type { Browser, BrowserType, LaunchOptions, Page } from 'playwright';
import { createResourceStack } from './resource-stack.mts';
import { activateToolbarTarget, waitForCondition } from './browser-verification-fixtures.mts';
import { createVerificationRoot, launchVerificationChrome } from './verification-launch.mts';
import { assertChromeLaunchAllowed } from './chrome-launch-guard.mts';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';

const popupHtml = await fs.readFile(new URL('../dist/popup/popup.html', import.meta.url), 'utf8');
const panelCss = await fs.readFile(new URL('../dist/css/panel.css', import.meta.url), 'utf8');
const popupCss = await fs.readFile(new URL('../dist/popup/popup.css', import.meta.url), 'utf8');
const popupBundle = await fs.readFile(new URL('../dist/popup/popup.js', import.meta.url), 'utf8');
const icon = await fs.readFile(new URL('../dist/icons/icon-32.png', import.meta.url));
const artifactDir = process.env.BPB_CAPTURE_POPUP_ARTIFACTS
    ? path.resolve(process.env.BPB_CAPTURE_POPUP_ARTIFACTS)
    : null;
if (artifactDir) await fs.mkdir(artifactDir, { recursive: true });

const shell = popupHtml
    .replace(/\s*<script\b[^>]*\bsrc=[^>]*><\/script>/gi, '')
    .replace(/\s*<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, '')
    .replace('../icons/icon-32.png', `data:image/png;base64,${icon.toString('base64')}`);

type PopupCase = { code: string; title?: string | null; action?: string | null; job?: unknown; provider?: string | null; retryAt?: number; message?: string };
type PopupVariant = { name: string; theme: string; viewport: { width: number; height: number }; deviceScaleFactor: number; scheme?: string };
type ListedExtension = { location: string; name: string };
type PopupMessage = { type: string };

// Hidden macOS runners occasionally fail one capture with this protocol error even
// though the page is healthy, so the evidence is retried before it fails the run.
const screenshotRetries = 3;
async function captureEvidence(page: Page, file: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            await page.screenshot({ path: file, fullPage: true });
            return;
        } catch (error) {
            if (attempt >= screenshotRetries || !/Unable to capture screenshot/.test((error as Error).message)) throw error;
            await new Promise(resolve => setTimeout(resolve, 500 * attempt));
        }
    }
}

const readyJob = (phase: string) => ({
    phase, provider: 'garmin', activityId: '777', hasCachedGpx: true, selectedIds: [1, 2],
    trackSummary: { originalPointCount: 6200, retainedPointCount: 3000, maxDeviationM: 2.4 },
    matches: Array.from({ length: 12 }, (_, index) => ({
        id: index + 1,
        name: index === 0 ? 'Mount_' + 'Long_Summit_Name_'.repeat(5) : `North Ridge Summit ${index + 1}`,
        classification: index % 2 ? 'probable' : 'strong', confidence: index % 2 ? 72 : 96,
        evidence: { distanceM: 8, elevationDeltaM: 4, trackQuality: 0.98 },
    })),
});

const CASES = Object.freeze([
    { code: 'unsupported', provider: null, title: 'Open an activity to begin', action: 'Settings' },
    { code: 'provider-page-not-ready', provider: 'strava', title: 'Activity is still loading', action: 'Reload activity' },
    { code: 'provider-session-not-ready', provider: 'garmin', title: 'Activity session isn’t ready', action: 'Reopen activity' },
    { code: 'provider-download-failed', provider: 'garmin', title: 'Couldn’t download the activity', action: 'Reopen activity' },
    { code: 'provider-export-failed', provider: 'garmin', title: 'The activity could not be exported', action: 'Reopen activity' },
    { code: 'provider-signed-out', provider: 'garmin', title: 'Sign in to your activity provider', action: 'Open Garmin sign in' },
    { code: 'provider-human-check', provider: 'strava', title: 'Your activity provider needs a human check', action: 'Return to Strava' },
    { code: 'provider-rate-limited', provider: 'strava', title: 'Strava request limit reached', action: null, retryAt: Date.now() + 120000 },
    { code: 'rate-limit', provider: 'garmin', title: 'Peakbagger request limit reached', action: null, retryAt: Date.now() + 120000 },
    { code: 'cloudflare', provider: 'strava', title: 'Peakbagger needs a human check', action: 'Open Peakbagger' },
    { code: 'provider-unavailable', provider: 'strava', title: 'Your activity provider is unavailable', action: 'Try again' },
    { code: 'garmin-history-activity', provider: 'garmin', title: 'Activity already imported', action: 'Capture again',
        message: 'You already finished or dismissed this activity. Capture it again only if its ascents are missing from Peakbagger. Saving an ascent you still have creates a duplicate.' },
    { code: 'track-too-large', provider: 'strava', title: 'This route is too large', action: null },
    ...['ready', 'opening', 'opened'].map(phase => ({
        code: phase, job: readyJob(phase),
        action: phase === 'ready' ? 'Open 2 drafts' : phase === 'opening' ? 'Opening drafts…' : 'Show opened drafts',
    })),
]);

const VARIANTS = Object.freeze([
    { name: 'light', theme: 'light', viewport: { width: 390, height: 600 }, deviceScaleFactor: 1 },
    { name: 'dark', theme: 'dark', viewport: { width: 390, height: 600 }, deviceScaleFactor: 1 },
    // Device scale is pixel density, not browser zoom. Native sizing below
    // separately checks opening the action popup over a tab at 200% zoom.
    { name: 'scale-2', theme: 'light', viewport: { width: 390, height: 600 }, deviceScaleFactor: 2 },
    ...[['light', 'dark'], ['dark', 'light'], ['system', 'light'], ['system', 'dark']]
        .map(([theme, scheme]) => ({ name: `${theme}-on-${scheme}`, theme, scheme,
            viewport: { width: 390, height: 600 }, deviceScaleFactor: 1 })),
]);

const verifyNativeSizing = async () => {
    const resources = createResourceStack();
    let failure = null;
    try {
        const profile = await createVerificationRoot(resources, 'bpb-capture-popup-', 'popup profile');
        const dist = await fs.realpath(new URL('../dist', import.meta.url));
        const context = await launchVerificationChrome(resources, 'popup browser', profile, {
            // Do not assign a viewport: browser action autosizing is the test.
            viewport: null,
            ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
            args: ['--enable-unsafe-extension-debugging'],
            extension: dist,
        });
        const control = await context.newPage();
        await control.goto('chrome://extensions-internals/');
        const record = await control.waitForFunction(() => {
            try {
                return JSON.parse(globalThis.document.body.innerText).find((item: ListedExtension) =>
                    item.location === 'COMMAND_LINE' && item.name === 'Better Peakbagger') || false;
            } catch { return false; }
        }, null, { timeout: 15_000 }).then(handle => handle.jsonValue());
        if (await fs.realpath(record.path) !== dist) throw new Error('Wrong extension registered');
        await control.goto(`chrome-extension://${record.id}/options/options.html`);
        const cdp = await context.browser()!.newBrowserCDPSession();
        const target = await waitForCondition(async () => {
            const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
            return targetInfos.find(item => item.url === control.url()) || false;
        }, { description: 'popup sizing control tab target' });
        await activateToolbarTarget(cdp, control, target.targetId);

        const readLayout = () => control.evaluate(() => {
            const views = globalThis.chrome.extension.getViews({ type: 'popup' });
            if (views.length !== 1) return { views: views.length };
            const popup = views[0];
            const document = popup.document;
            const card = document.querySelector('.state-card')?.getBoundingClientRect();
            return {
                viewportWidth: popup.innerWidth,
                viewportHeight: popup.innerHeight,
                bodyWidth: document.body.getBoundingClientRect().width,
                documentWidth: document.documentElement.scrollWidth,
                deviceScaleFactor: popup.devicePixelRatio,
                theme: document.documentElement.dataset.bpbTheme,
                title: document.querySelector('.state-title')?.textContent,
                cardBottom: card?.bottom,
            };
        });
        const results = [];
        for (const theme of ['light', 'dark']) {
            for (const tabZoom of [1, 2]) {
                await control.evaluate(async ({ theme, tabZoom }) => {
                    await globalThis.chrome.storage.sync.set({ bpbSettings: { theme } });
                    await globalThis.chrome.tabs.setZoom(tabZoom);
                    if (await globalThis.chrome.tabs.getZoom() !== tabZoom) {
                        throw new Error('Source tab zoom did not apply');
                    }
                }, { theme, tabZoom });
                await cdp.send('Extensions.triggerAction', { id: record.id, targetId: target.targetId });
                try {
                    await control.waitForFunction(theme => {
                        const popup = globalThis.chrome.extension.getViews({ type: 'popup' })[0];
                        return popup?.document.querySelector('.state-title')?.textContent
                            === 'Open an activity to begin'
                            && popup.document.documentElement.dataset.bpbTheme === theme
                            && popup.innerWidth === 390
                            && popup.document.body.getBoundingClientRect().width === 390;
                    }, theme, { timeout: 5_000 });
                } catch (error) {
                    throw new Error(`Native popup sizing failed (${theme}, tab zoom ${tabZoom}): `
                        + JSON.stringify(await readLayout()), { cause: error });
                }
                const layout = await readLayout();
                if (layout.documentWidth! > 390 || layout.cardBottom! > layout.viewportHeight!) {
                    throw new Error(`Native popup clipped: ${JSON.stringify(layout)}`);
                }
                results.push({ theme, tabZoom, ...layout });
                await control.evaluate(() => {
                    globalThis.chrome.extension.getViews({ type: 'popup' })[0].close();
                });
                await control.waitForFunction(() =>
                    globalThis.chrome.extension.getViews({ type: 'popup' }).length === 0);
            }
        }
        console.log(JSON.stringify({
            browser: 'chrome-action-popup', version: context.browser()!.version(),
            hidden: true, viewportOverride: null, results,
        }));
    } catch (error) {
        failure = error;
    }
    await resources.dispose(failure as null);
};

const renderCase = async (browser: Browser, browserName: string, item: PopupCase, variant: PopupVariant) => {
    const context = await browser.newContext({
        viewport: variant.viewport,
        deviceScaleFactor: variant.deviceScaleFactor,
        colorScheme: (variant.scheme || variant.theme) as 'light' | 'dark',
    });
    const page = await context.newPage();
    try {
        await page.setContent(shell, { waitUntil: 'domcontentloaded' });
        await page.addStyleTag({ content: panelCss });
        await page.addStyleTag({ content: popupCss });
        await page.evaluate(({ theme, job }: { theme: string; job: unknown }) => {
            if (theme !== 'system') globalThis.document.documentElement.setAttribute('data-bpb-theme', theme);
            globalThis.chrome = {
                tabs: {
                    query: async () => [{ id: 9 }],
                    create: async () => ({}),
                    update: async () => ({}),
                    reload: async () => {},
                },
                storage: {
                    sync: {
                        get: async () => ({ bpbSettings: { units: 'imperial', theme } }),
                        set: async () => {},
                    },
                    onChanged: { addListener() {}, removeListener() {} },
                },
                runtime: {
                    sendMessage: async (message: PopupMessage) => ['CAPTURE_START', 'CAPTURE_STATUS'].includes(message.type)
                        ? job
                        : { ok: true },
                    openOptionsPage: async () => {},
                },
            } as unknown as typeof chrome;
        }, {
            theme: variant.theme,
            job: item.job || {
                phase: 'error',
                provider: item.provider,
                activityId: '777',
                error: { code: item.code, ...(item.retryAt ? { retryAt: item.retryAt } : {}), ...(item.message ? { message: item.message } : {}) },
            },
        });
        await page.addScriptTag({ content: popupBundle });
        await page.waitForFunction(({ title, action }: PopupCase) => title
            ? globalThis.document.querySelector('.state-title')?.textContent === title
            : globalThis.document.querySelector('#open-drafts')?.textContent === action, item);
        const layout = await page.evaluate((theme?: string) => {
            const viewportWidth = globalThis.document.documentElement.clientWidth;
            const viewportHeight = globalThis.document.documentElement.clientHeight;
            const card = globalThis.document.querySelector('.state-card') || globalThis.document.querySelector('#results');
            const cardRect = card?.getBoundingClientRect();
            const buttons = [...card!.querySelectorAll<HTMLButtonElement>('button:not([hidden])')].map(button => {
                const rect = button.getBoundingClientRect();
                return { label: button.textContent, left: rect.left, right: rect.right, bottom: rect.bottom,
                    disabled: button.disabled || button.getAttribute('aria-disabled') === 'true' };
            });
            const names = [...card!.querySelectorAll('.peak-name')].map(name => {
                const rect = name.getBoundingClientRect();
                const row = name.closest('.peak-row');
                return { left: rect.left, right: rect.right, rowRight: row!.getBoundingClientRect().right,
                    overflow: name.scrollWidth > name.clientWidth + 1 };
            });
            const swatch = globalThis.document.createElement('span');
            swatch.style.backgroundColor = `var(--${theme}-bg)`;
            globalThis.document.body.append(swatch);
            const expectedBackground = globalThis.getComputedStyle(swatch).backgroundColor;
            swatch.remove();
            return {
                viewportWidth,
                viewportHeight,
                documentWidth: globalThis.document.documentElement.scrollWidth,
                bodyWidth: globalThis.document.body.getBoundingClientRect().width,
                card: cardRect ? { left: cardRect.left, right: cardRect.right, bottom: cardRect.bottom } : null,
                buttons,
                names,
                background: globalThis.getComputedStyle(globalThis.document.body).backgroundColor,
                expectedBackground,
            };
        }, variant.theme === 'system' ? variant.scheme : variant.theme);
        if (layout.background !== layout.expectedBackground) {
            throw new Error(`${browserName} ${variant.name} resolved the wrong theme: ${JSON.stringify(layout)}`);
        }
        const expectedLabels = item.action ? [item.action, ...(item.job ? ['Delete captured track data'] : [])] : [];
        const actualLabels = layout.buttons.map(button => button.label);
        if (JSON.stringify(actualLabels) !== JSON.stringify(expectedLabels)) {
            throw new Error(`${browserName} ${variant.name} ${item.code} actions: ${JSON.stringify(actualLabels)}`);
        }
        const horizontallyContained = layout.documentWidth <= layout.viewportWidth + 1
            && layout.bodyWidth <= layout.viewportWidth + 1
            && layout.card!.left >= -1
            && layout.card!.right <= layout.viewportWidth + 1
            && layout.buttons.every(button => button.left >= -1 && button.right <= layout.viewportWidth + 1);
        if (!horizontallyContained) {
            throw new Error(`${browserName} ${variant.name} ${item.code} overflowed: ${JSON.stringify(layout)}`);
        }
        if (layout.card!.bottom > layout.viewportHeight + 1) {
            throw new Error(`${browserName} ${variant.name} ${item.code} clipped vertically: ${JSON.stringify(layout)}`);
        }
        if (item.job && (layout.buttons.some(button => button.bottom > layout.viewportHeight + 1)
            || layout.names.some(name => name.right > name.rowRight || name.overflow)
            || layout.buttons[0].disabled !== (item.code === 'opening'))) {
            throw new Error(`${browserName} ${variant.name} ${item.code} results clipped or unusable: ${JSON.stringify(layout)}`);
        }
        if (artifactDir) {
            await captureEvidence(page, path.join(artifactDir, `${browserName}-${variant.name}-${item.code}.png`
                .replaceAll(/[^a-z0-9.-]+/gi, '-').toLowerCase()));
        }
        return {
            code: item.code,
            action: item.action,
            documentWidth: layout.documentWidth,
            bodyWidth: layout.bodyWidth,
            cardBottom: Math.round(layout.card!.bottom * 10) / 10,
            background: layout.background,
        };
    } catch (error) {
        if (artifactDir) await page.screenshot({
            path: path.join(artifactDir, `${browserName}-${variant.name}-${item.code}-failure.png`),
            fullPage: true,
        }).catch(() => {});
        throw error;
    } finally {
        await context.close();
    }
};

const verifyBrowser = async ({ name, engine, launch }: { name: string; engine: BrowserType; launch: LaunchOptions }) => {
    let browser = null;
    try {
        if (engine === chromium) assertChromeLaunchAllowed();
        else assertFirefoxLaunchAllowed();
        browser = await engine.launch({ headless: true, ...launch });
        const variants: Record<string, unknown[]> = {};
        for (const variant of VARIANTS) {
            variants[variant.name] = [];
            for (const item of CASES) {
                variants[variant.name].push(await renderCase(browser, name, item, variant));
            }
        }
        console.log(JSON.stringify({
            browser: name,
            version: browser.version(),
            hidden: true,
            cssViewport: '390x600',
            deviceScaleFactors: [1, 2],
            cases: CASES.length,
            variants,
            screenshots: artifactDir || 'disabled',
        }));
    } finally {
        await browser?.close();
    }
};

await verifyNativeSizing();
await verifyBrowser({ name: 'chrome', engine: chromium, launch: { channel: 'chromium' } });
await verifyBrowser({ name: 'firefox', engine: firefox, launch: {} });
