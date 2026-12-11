/* global window, document, scrollX, scrollY, innerWidth, getComputedStyle */
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// Actual packaged UI with synthetic runtime replies. Native host-permission
// prompts and real Garmin/Peakbagger sessions require separate verification.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { chromium, firefox, type Browser } from 'playwright';
import { assertChromeLaunchAllowed } from './chrome-launch-guard.mts';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { createFixtureCertificate, resolveFixtureFile, sendFixtureFile } from './browser-verification-fixtures.mts';
import { settingsSchema as Schema } from '../src/settings/settings-schema.ts';
import { initSectionNav } from '../src/ui/section-nav.ts';

// The packaged pages run against this synthetic runtime; its shape is owned by
// the init script below and only ever read back by this verifier.
interface Geometry { scroll: number[]; boxes: Record<string, number>[] }
interface FixtureMessage { type: string; patch?: Record<string, unknown>; [key: string]: unknown }
interface GarminUiState { configured: boolean; enabled: boolean; pending: number; queued?: number; cid: string | null;
    items: GarminUiRow[]; history?: unknown[]; connectedDate?: string; checking?: boolean; error?: { code: string; message?: string } | null;
    peakbaggerBlocked?: { code: string } | null; manual?: boolean }
interface GarminUiRow { id: string; owner: string; cid: string; phase: string; saved: unknown[]; summary: { date: string; type: string; name?: string; localStart?: string };
    analysis: { matches: { id: number; name: string; classification: string }[]; hasTimestamps?: boolean } | null; handoff?: unknown }
interface GarminUiFixture { mode: string; checks: number; connects: number; accesses: number; opens: number; captures: number; statuses: number;
    closed?: number; state: GarminUiState; holdSettings?: boolean; readGate?: Promise<unknown>; releaseSettings?: (value?: unknown) => void;
    finishOpen?: (value?: unknown) => void; setTheme: (value: string) => void; setEnabled: (value: boolean) => void }
declare global { interface Window { fixture: GarminUiFixture } }
import { assertSettingsHierarchy, readSettingsHierarchy } from './verify-settings-navigation.mts';
const args = process.argv.slice(2);
assert(args.length === 0 || (args.length === 1 && ['--popup', '--navigation'].includes(args[0])), 'Only --popup or --navigation is supported');
const popupOnly = args.includes('--popup');
const navigationOnly = args.includes('--navigation');
assertChromeLaunchAllowed();
const root = path.resolve(process.env.BPB_VERIFY_GARMIN_SOURCE || new URL('../dist/', import.meta.url).pathname);
const output = '/tmp/garmin-implementation-ui'; await mkdir(output, { recursive: true });
const certificate = await createFixtureCertificate({ label: 'garmin-ui' });
const server = createServer({ key: certificate!.key, cert: certificate!.cert }, async (request, response) => {
    try {
        const pathname = new URL(request.url!, 'https://www.peakbagger.com').pathname;
        // Other settings sections retain their real markup and styles, but
        // their unrelated network/account controllers stay idle in this fixture.
        // Keep the real navigation controller: an empty options.js masks broken
        // fragment landings when Garmin appears after the settings read.
        if (pathname === '/options/options.js') { response.setHeader('content-type', 'text/javascript'); response.end(`(${initSectionNav})();`); return; }
        const file = await resolveFixtureFile(pathname, root);
        if (!file) { response.writeHead(404); response.end(); return; }
        await sendFixtureFile(response, file);
    } catch { response.writeHead(500); response.end(); }
});
const browsers: Browser[] = []; let cases = 0;
try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `https://www.peakbagger.com:${(server.address() as AddressInfo).port}`;
    for (const name of ['chromium', 'firefox']) {
        console.log(`Starting hidden ${name} Garmin UI checks`);
        if (name === 'chromium') assertChromeLaunchAllowed();
        else assertFirefoxLaunchAllowed();
        const browser = name === 'chromium' ? await chromium.launch({ channel: 'chromium', headless: true, timeout: 30000,
            args: ['--host-resolver-rules=MAP www.peakbagger.com 127.0.0.1', ...certificate!.chromeTrustArgs], ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] })
            : await firefox.launch({ headless: true, timeout: 30000, firefoxUserPrefs: { 'network.dns.localDomains': 'www.peakbagger.com' } });
        browsers.push(browser);
        const context = await browser.newContext({ ignoreHTTPSErrors: true, reducedMotion: 'reduce' });
        context.setDefaultTimeout(15000);
        await context.addInitScript(defaults => {
            const prefs = { ...defaults, removeGpxTimestamps: true,
                theme: new window.URLSearchParams(window.location.search).get('theme') || defaults.theme,
                ...(window.location.search.includes('disabled') ? { enableGarminInbox: false } : {}) };
            const listeners: ((changes: Record<string, unknown>, area: string) => void)[] = [];
            const row: GarminUiRow = { id: '123', owner: '1234', cid: '5678', phase: 'ready', saved: [], summary: { date: '2026-10-23', type: 'hiking' },
                analysis: { matches: [{ id: 123, name: 'Example Mountain', classification: 'strong' }, { id: 124, name: 'Example Ridge', classification: 'probable' }], hasTimestamps: true } };
            window.fixture = ({ mode: 'success', checks: 0, connects: 0, accesses: 0, opens: 0, captures: 0, statuses: 0, state: { configured: true, enabled: true, pending: 1, cid: '5678', items: [row], history: [], connectedDate: '2026-10-23' } }) as unknown as GarminUiFixture;
            if (window.location.search.includes('setup')) Object.assign(window.fixture.state, { configured: false, enabled: false, pending: 0, cid: null, items: [] });
            if (window.location.pathname.endsWith('/popup/popup.html')) window.fixture.state.queued = 1;
            if (window.location.search.includes('navigation')) {
                window.fixture.holdSettings = true;
                window.fixture.readGate = new Promise(resolve => { window.fixture.releaseSettings = resolve; });
            }
            // Several activities, listed out of order, in each state a row can show.
            if (window.location.search.includes('list')) window.fixture.state.queued = 1;
            if (window.location.search.includes('list')) window.fixture.state.items = [
                { ...row, id: '201', phase: 'no-matches', analysis: null, summary: { date: '2026-11-02', localStart: '2026-11-02 07:30:00', type: 'mountaineering' } },
                { ...row, id: '204', phase: 'waiting', analysis: null, summary: { date: '2026-11-04', localStart: '2026-11-04 06:15:00', type: 'hiking', name: 'Lake Serene and Bridal Veil Falls with a very long Garmin activity title' } },
                { ...row, id: '203', summary: { date: '2026-11-03', localStart: '2026-11-03 14:10:00', type: 'hiking', name: 'Snohomish County Hiking' } },
                { ...row, id: '202', handoff: true, summary: { date: '2026-11-02', localStart: '2026-11-02 13:00:00', type: 'mountaineering', name: 'Mount Pilchuck' } },
            ];
            if (window.location.search.includes('queued')) {
                row.analysis = null; row.phase = 'waiting';
                window.fixture.state.queued = 1;
                window.fixture.state.peakbaggerBlocked = { code: 'cloudflare' };
            }
            window.fixture.setTheme = (value: string) => { prefs.theme = value; document.documentElement.dataset.bpbTheme = value; };
            window.fixture.setEnabled = (value: boolean) => { prefs.enableGarminInbox = value; listeners.forEach(fn => fn({ bpbSettings: { newValue: prefs } }, 'sync')); };
            (window as unknown as { chrome: unknown }).chrome = { permissions: { request: async () => true }, storage: { sync: { get: async () => { if (window.fixture.holdSettings) await window.fixture.readGate; return { bpbSettings: prefs }; } },
                local: { get: async () => ({ bpbDeviceSettings: { schemaVersion: 1, settings: prefs } }) }, onChanged: { addListener: (fn: (typeof listeners)[number]) => listeners.push(fn), removeListener() {} } },
            tabs: { query: async () => [{ id: 1, url: 'https://www.peakbagger.com/default.aspx' }], getCurrent: async () => ({ id: 1 }) }, runtime: { sendMessage: async (message: FixtureMessage) => {
                if (message!.type === 'GARMIN_STATUS') window.fixture.statuses++;
                if (message!.type === 'SETTINGS_PATCH') { Object.assign(prefs, message!.patch); return { ok: true, settings: prefs }; }
                if (message!.type === 'GARMIN_SUMMARY') return { ok: true, ...structuredClone(window.fixture.state) };
                if (message!.type === 'CAPTURE_STATUS') return null;
                if (message!.type === 'CAPTURE_START') window.fixture.captures++;
                if (message!.type === 'GARMIN_INBOX_OPEN') {
                    window.fixture.opens++;
                    return new Promise(resolve => { window.fixture.finishOpen = resolve; });
                }
                if (message!.type === 'GARMIN_DISMISS') {
                    const dismissed = window.fixture.state.items.find(item => item.id === message!.id)!;
                    window.fixture.state.items = window.fixture.state.items.filter(item => item !== dismissed);
                    window.fixture.state.history = [{ id: dismissed.id, date: dismissed.summary.date, dismissed: true, undoAvailable: true }];
                }
                if (message!.type === 'GARMIN_UNDO') { window.fixture.state.items = [row]; window.fixture.state.history = []; }
                if (message!.type === 'GARMIN_OPEN_DRAFTS') { window.fixture.opens++; await new Promise(resolve => setTimeout(resolve, 350)); row.handoff = true; }
                if (message!.type === 'GARMIN_CONNECT') { window.fixture.connects++; await new Promise(resolve => setTimeout(resolve, 350));
                    if (window.fixture.mode !== 'success') return { ok: false, error: { message: 'Garmin didn’t accept this key. Copy the full key or get a new one.' } };
                    window.fixture.state.configured = true; window.fixture.state.enabled = true; }
                if (message!.type === 'GARMIN_ACCESS') { window.fixture.accesses++; await new Promise(resolve => setTimeout(resolve, 350));
                    if (window.fixture.mode !== 'success') return { ok: false, error: { message: 'Garmin access was not granted.' } };
                    window.fixture.state.error = null; }
                if (message!.type === 'GARMIN_CHECK') { window.fixture.checks++; window.fixture.state.checking = true;
                    setTimeout(() => { window.fixture.state.checking = false; window.fixture.state.error = { code: 'key-rejected', message: 'Garmin needs a new API key. Imports paused; your drafts are safe.' }; }, 350); }
                return { ok: true, ...structuredClone(window.fixture.state) };
            } } };
        }, Schema.DEFAULTS);
        const page = await context.newPage(); const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const geometry = (selectors: string[]) => page.evaluate(targets => ({ scroll: [scrollX, scrollY, document.querySelector('.content')?.scrollTop || 0], boxes: targets.map(s => {
            const r = document.querySelector(s)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height };
        }) }), selectors);
        const stable = (before: Geometry, after: Geometry) => { assert.deepEqual(after.scroll, before.scroll); before.boxes.forEach((box, i) => Object.keys(box).forEach(key => assert(Math.abs(box[key] - after.boxes[i][key]) <= 1, `${name} shifted ${i}.${key}: ${box[key]} → ${after.boxes[i][key]}`))); };
        for (const theme of ['light', 'dark']) for (const width of popupOnly ? [] : [1180, 390]) {
            console.log(`${name}: ${theme}/${width}`);
            await page.setViewportSize({ width, height: 1000 });
            const landing = async () => {
                await page.waitForFunction(() => !!window.fixture.releaseSettings);
                assert(await page.locator('#capture-garmin').isHidden(), 'The fragment target must stay hidden until settings resolve');
                await page.evaluate(() => { window.fixture.holdSettings = false; window.fixture.releaseSettings!(); });
                try {
                    await page.waitForFunction(() => {
                        const content = document.querySelector<HTMLElement>('.content'), target = document.getElementById('capture-garmin');
                        const margin = parseFloat(getComputedStyle(target!).scrollMarginTop) || 0;
                        return !target!.hidden && content!.scrollTop > 0 && content!.style.scrollBehavior === ''
                            && Math.abs(target!.getBoundingClientRect().top - content!.getBoundingClientRect().top - margin) <= 1
                            && document.querySelector('.side-nav [aria-current]')?.getAttribute('href') === '#capture-garmin';
                    });
                } catch (error) {
                    throw new Error(`Garmin return did not land: ${JSON.stringify(await geometry(['#capture-garmin', '.content', '.side-nav']))}`, { cause: error });
                }
            };
            await page.goto(`${origin}/options/options.html?navigation#capture-garmin`);
            await landing();
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            await page.locator('.garmin-inbox-link').click();
            await page.locator('.garmin-activity').waitFor();
            await page.goBack();
            await landing();
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            const landed = await geometry(['#capture-garmin', '.content', '.side-nav']);
            await page.evaluate(() => window.fixture.setEnabled(true));
            stable(landed, await geometry(['#capture-garmin', '.content', '.side-nav']));
            // Later preference updates must not steal the reader's position.
            await page.evaluate(() => {
                const content = document.querySelector('.content');
                content!.scrollTo({ top: content!.scrollTop + 100, behavior: 'instant' });
            });
            const scrolled = await geometry(['#capture-garmin', '.content', '.side-nav']);
            await page.evaluate(() => window.fixture.setEnabled(true));
            stable(scrolled, await geometry(['#capture-garmin', '.content', '.side-nav']));
            await page.goForward();
            await page.locator('.garmin-activity').waitFor();
            await page.locator('.garmin-brand a').click();
            await page.waitForFunction(() => {
                const content = document.querySelector<HTMLElement>('.content'), target = document.getElementById('capture-garmin');
                return target && content && !target.hidden && content.scrollTop > 0 && content.style.scrollBehavior === ''
                    && Math.abs(target.getBoundingClientRect().top - content.getBoundingClientRect().top
                        - parseFloat(getComputedStyle(target).scrollMarginTop)) <= 1;
            });
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            assertSettingsHierarchy(await page.evaluate(readSettingsHierarchy));
            for (const zoom of [1, 2]) {
                await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
                assertSettingsHierarchy(await page.evaluate(readSettingsHierarchy));
                if (name === 'chromium') for (const section of ['general-features', 'map-chart-map', 'capture-garmin']) {
                    await page.locator(`#${section}`).evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
                    await page.screenshot({ path: path.join(output, `hierarchy-${section}-${width}-${theme}-${zoom}x.png`) });
                    if (section === 'map-chart-map') {
                        await page.locator('#map-route-width').evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
                        await page.screenshot({ path: path.join(output, `hierarchy-map-controls-${width}-${theme}-${zoom}x.png`) });
                    }
                }
            }
            await page.evaluate(() => { document.documentElement.style.zoom = ''; });
            if (name === 'chromium') await page.screenshot({ path: path.join(output, `navigation-${width}-${theme}.png`) });
            if (navigationOnly) { cases++; continue; }
            await page.goto(`${origin}/options/options.html#capture-garmin`);
            await page.locator('#garmin-key-status').filter({ hasText: 'Connected on this device' }).waitFor();
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            assert.equal(await page.getByRole('button', { name: 'Enable Garmin drafts', exact: true }).count(), 0,
                'Connecting Garmin must not leave a second draft activation step');
            const actionSizes = await page.evaluate(() => ['#garmin-connect', '#garmin-save', '#settings-backup-export']
                .map(selector => ({ selector, height: document.querySelector(selector)!.getBoundingClientRect().height })));
            for (const action of actionSizes) assert(action.height >= 32 && action.height <= 36,
                `${name}/${width}: action buttons must use the compact shared size: ${JSON.stringify(actionSizes)}`);
            assert(Math.max(...actionSizes.map(action => action.height)) - Math.min(...actionSizes.map(action => action.height)) <= 1,
                `${name}/${width}: Garmin and existing settings actions must have equal heights: ${JSON.stringify(actionSizes)}`);
            assert.equal(await page.locator('#garmin-connect').evaluate(el => el.classList.contains('primary')), false,
                'Reconnecting an already connected account is a secondary action');
            const entry = await geometry(['#garmin-key', '#garmin-show-key']);
            await page.locator('#garmin-show-key').click();
            assert.equal(await page.locator('#garmin-key').getAttribute('type'), 'text');
            stable(entry, await geometry(['#garmin-key', '#garmin-show-key']));
            await page.locator('#garmin-show-key').click();
            stable(entry, await geometry(['#garmin-key', '#garmin-show-key']));
            await page.locator('#garmin-key').fill('fictional-demo-key-for-layout');
            await page.evaluate(() => { window.fixture.mode = 'rejected'; });
            const button = page.locator('#garmin-connect'); await button.focus();
            const selectors = ['#garmin-connect', '#capture-garmin h3', '#garmin-preferences'];
            const before = await geometry(selectors);
            await button.press('Enter'); await page.waitForFunction(() => document.querySelector('#garmin-connect')!.getAttribute('aria-busy') === 'true');
            stable(before, await geometry(selectors));
            await button.press('Enter');
            await page.locator('#garmin-key-status').filter({ hasText: 'Garmin didn’t accept' }).waitFor();
            stable(before, await geometry(selectors));
            assert.equal(await page.evaluate(() => window.fixture.connects), 1);
            assert(await button.evaluate(el => document.activeElement === el));
            await page.evaluate(() => { window.fixture.mode = 'success'; });
            await button.press('Enter');
            await page.waitForFunction(() => document.querySelector('#garmin-connect')!.getAttribute('aria-busy') === 'true');
            stable(before, await geometry(selectors));
            await page.locator('#garmin-key-status').filter({ hasText: 'Connected on this device' }).waitFor();
            stable(before, await geometry(selectors));
            assert.equal(await page.evaluate(() => window.fixture.connects), 2);
            assert(await button.evaluate(el => document.activeElement === el));
            assert.equal(await page.locator('.garmin-key-label a').getAttribute('href'), 'https://connect.garmin.com/app/settings/personalApiToken');
            await page.locator('#garmin-frequency').selectOption('0');
            assert.equal(await page.locator('#garmin-recent-help').textContent(), 'How far back Check now looks.');
            const types = page.locator('#garmin-types');
            assert.equal(await types.inputValue(), 'walking');
            assert.equal(await types.locator('option:checked').textContent(), 'Mountain activities');
            assert.match(await page.locator('label[for="garmin-types"] small').textContent() ?? '', /rock climbing, mountaineering and backcountry skiing/);
            await types.scrollIntoViewIfNeeded();
            const beforeTypes = await geometry(['#garmin-types', '#garmin-save', '#garmin-scope-note']);
            await types.selectOption('all');
            stable(beforeTypes, await geometry(['#garmin-types', '#garmin-save', '#garmin-scope-note']));
            await types.selectOption('walking');
            stable(beforeTypes, await geometry(['#garmin-types', '#garmin-save', '#garmin-scope-note']));
            const save = page.locator('#garmin-save'); await save.focus();
            const beforeSave = await geometry(['#garmin-save', '#garmin-scope-note', '#garmin-preferences > details']);
            await save.press('Enter');
            await page.locator('#garmin-settings-status').filter({ hasText: 'Preferences saved.' }).waitFor();
            stable(beforeSave, await geometry(['#garmin-save', '#garmin-scope-note', '#garmin-preferences > details']));
            if (name === 'chromium') {
                await page.screenshot({ path: path.join(output, `settings-${width}-${theme}-top.png`) });
                await page.locator('#garmin-save').scrollIntoViewIfNeeded();
                await page.screenshot({ path: path.join(output, `settings-${width}-${theme}-actions.png`) });
            }
            if (width === 1180) {
                await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
                await types.scrollIntoViewIfNeeded();
                assert(await page.evaluate(() => {
                    const content = document.querySelector('.content');
                    return content!.scrollWidth <= content!.clientWidth + 1;
                }), 'The expanded activity description must wrap at 200% zoom');
                const enlarged = await geometry(['#garmin-types', '#garmin-save', '#garmin-scope-note']);
                await types.selectOption('all');
                stable(enlarged, await geometry(['#garmin-types', '#garmin-save', '#garmin-scope-note']));
                await types.selectOption('walking');
                stable(enlarged, await geometry(['#garmin-types', '#garmin-save', '#garmin-scope-note']));
                if (name === 'chromium') await page.screenshot({ path: path.join(output, `settings-${theme}-zoom.png`) });
                await page.evaluate(() => { document.documentElement.style.zoom = ''; });
            }
            assert.equal(await page.locator('#garmin-enable').count(), 0, 'Connected accounts have no separate activation');
            await page.evaluate(() => {
                window.fixture.state.error = { code: 'permission', message: 'Allow Garmin access to continue.' };
                window.fixture.setEnabled(true);
            });
            const access = page.locator('#garmin-access'); await access.waitFor({ state: 'visible' }); await access.focus();
            const accessSelectors = ['#garmin-access', '#garmin-save', '.garmin-inbox-link', '#garmin-preferences > details'];
            const beforeAccess = await geometry(accessSelectors);
            await page.evaluate(() => { window.fixture.mode = 'access-rejected'; });
            await access.press('Enter');
            await page.waitForFunction(() => document.querySelector('#garmin-access')!.getAttribute('aria-busy') === 'true');
            stable(beforeAccess, await geometry(accessSelectors));
            await access.press('Enter');
            await page.locator('#garmin-settings-status').filter({ hasText: 'Garmin access was not granted.' }).waitFor();
            stable(beforeAccess, await geometry(accessSelectors));
            assert.equal(await page.evaluate(() => window.fixture.accesses), 1);
            assert(await access.evaluate(el => document.activeElement === el));
            await page.evaluate(() => { window.fixture.mode = 'success'; });
            await access.press('Enter');
            await page.locator('#garmin-settings-status').filter({ hasText: 'Garmin drafts enabled.' }).waitFor();
            assert(await access.isHidden(), 'Recovered permission removes its recovery action');
            assert.equal(await page.evaluate(() => window.fixture.accesses), 2);
            await page.locator('#garmin-preferences > details').evaluate((el: HTMLDetailsElement) => { el.open = true; });
            const beforeDelete = await page.locator('#garmin-settings-status').textContent();
            await page.locator('#garmin-delete').focus(); await page.locator('#garmin-delete').press('Enter');
            await page.waitForFunction(() => document.activeElement!.id === 'garmin-delete-confirm');
            assert.match(await page.locator('#garmin-delete-confirmation-title').textContent() ?? '', /^Delete \d+ local Garmin draft/);
            if (name === 'chromium') await page.locator('#garmin-preferences > details').screenshot({ path: path.join(output, `delete-confirm-${width}-${theme}.png`) });
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => document.activeElement!.id === 'garmin-delete' && document.querySelector<HTMLElement>('#garmin-delete-confirmation')!.hidden);
            assert.equal(await page.locator('#garmin-settings-status').textContent(), beforeDelete);
            await page.goto(`${origin}/options/options.html?setup#capture-garmin`);
            await page.locator('#garmin-key-status').filter({ hasText: 'Not connected' }).waitFor();
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            const setup = page.locator('#garmin-connect');
            await page.locator('#garmin-key').fill('fictional-first-connection-key'); await setup.focus();
            const setupSelectors = ['#garmin-connect', '#capture-garmin h3', '.garmin-key-form'];
            const beforeSetup = await geometry(setupSelectors);
            await setup.press('Enter');
            await page.waitForFunction(() => document.querySelector('#garmin-connect')!.getAttribute('aria-busy') === 'true');
            stable(beforeSetup, await geometry(setupSelectors));
            await setup.press('Enter');
            await page.locator('#garmin-settings-status').filter({ hasText: 'Open Peakbagger and sign in to prepare' }).waitFor();
            assert.equal(await page.evaluate(() => window.fixture.connects), 1);
            assert(await page.evaluate(() => window.fixture.state.enabled));
            assert.equal(await page.locator('#garmin-enable').count(), 0);
            assert(await setup.evaluate(el => document.activeElement === el));
            stable(beforeSetup, await geometry(setupSelectors));
            await page.locator('#garmin-save').scrollIntoViewIfNeeded();
            const readySelectors = ['#garmin-save', '.garmin-inbox-link', '#garmin-preferences > details'];
            for (const zoom of width === 1180 ? [1, 2] : [1]) {
                await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
                await page.locator('#garmin-save').scrollIntoViewIfNeeded();
                await page.evaluate(() => { window.fixture.state.cid = null; window.fixture.setEnabled(true); });
                await page.locator('#garmin-settings-status').filter({ hasText: 'Open Peakbagger and sign in to prepare' }).waitFor();
                const binding = await geometry(readySelectors);
                if (name === 'chromium') await page.screenshot({ path: path.join(output, `setup-${width}-${theme}-${zoom}x-waiting.png`) });
                await page.evaluate(() => { window.fixture.state.cid = '5678'; window.fixture.setEnabled(true); });
                await page.locator('#garmin-settings-status').filter({ hasText: 'Garmin drafts enabled.' }).waitFor();
                stable(binding, await geometry(readySelectors));
                assert(await page.evaluate(() => { const content = document.querySelector('.content'); return content!.scrollWidth <= content!.clientWidth + 1; }));
                assert.equal(await page.evaluate(() => document.documentElement.dataset.bpbTheme), theme);
                if (name === 'chromium') await page.screenshot({ path: path.join(output, `setup-${width}-${theme}-${zoom}x-ready.png`) });
            }
            await page.goto(`${origin}/options/inbox.html?queued`);
            await page.locator('#inbox-queue').filter({ hasText: '1 activity waiting' }).waitFor();
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            assert.match(await page.locator('#inbox-status').textContent() ?? '', /human check/);
            assert(await page.locator('#inbox-resume-peaks').isVisible());
            const queuedGeometry = await geometry(['#inbox-check', 'h1', '#inbox-list', 'footer']);
            await page.evaluate(() => { window.fixture.state.peakbaggerBlocked = { code: 'rate-limit' }; });
            await page.locator('#inbox-status').filter({ hasText: 'asked us to wait' }).waitFor();
            stable(queuedGeometry, await geometry(['#inbox-check', 'h1', '#inbox-list', 'footer']));
            if (name === 'chromium') await page.screenshot({ path: path.join(output, `queued-${width}-${theme}.png`) });
            // The info button joins the reserved recovery line without growing it:
            // the list does not move as the queue empties and refills.
            const why = page.locator('#inbox-why-peakbagger'), whyNote = page.locator('#inbox-why-peakbagger-note');
            const listTop = () => page.evaluate(() => document.querySelector('#inbox-list')!.getBoundingClientRect().top + scrollY);
            const queuedTop = await listTop();
            await page.evaluate(() => { window.fixture.state.queued = 0; });
            await page.locator('#inbox-resume').waitFor({ state: 'hidden' });
            assert(Math.abs(await listTop() - queuedTop) <= 1, `${name} the queue line's info button moved the list`);
            await page.evaluate(() => { window.fixture.state.queued = 1; });
            await why.waitFor();
            const target = await why.boundingBox();
            assert(target && target.width >= 24 && target.height >= 24, `${name} info button is below the 24px target size`);
            // Opening is a requested expansion: the trigger and everything above it hold still.
            const whySelectors = ['.garmin-heading', '#inbox-check', '#inbox-why-peakbagger'];
            const closedWhy = await geometry(whySelectors);
            await why.focus(); await page.keyboard.press('Enter');
            await whyNote.waitFor();
            assert.equal(await why.getAttribute('aria-expanded'), 'true');
            stable(closedWhy, await geometry(whySelectors));
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            if (name === 'chromium') await page.locator('#inbox-content .garmin-workspace').screenshot({ path: path.join(output, `why-peakbagger-${width}-${theme}.png`) });
            await page.evaluate(value => scrollTo(0, value), closedWhy.scroll[1]);
            await page.keyboard.press('Escape');
            await whyNote.waitFor({ state: 'hidden' });
            assert(await why.evaluate(el => document.activeElement === el), 'Escape keeps focus on the info button');
            stable(closedWhy, await geometry(whySelectors));
            // If the queue drains while the note is open and focused, both close and focus moves to Check now.
            await page.keyboard.press('Enter'); await whyNote.waitFor();
            await page.evaluate(() => { window.fixture.state.queued = 0; });
            await page.locator('#inbox-resume').waitFor({ state: 'hidden' });
            assert(await whyNote.isHidden());
            await page.waitForFunction(() => document.activeElement!.id === 'inbox-check');
            await page.evaluate(() => { window.fixture.state.queued = 1; });
            await why.waitFor();
            // The list is newest first, one compact row per activity, with every
            // row's Review in the same column whether or not it can be dismissed.
            await page.goto(`${origin}/options/inbox.html?list`);
            await page.locator('#inbox-list .garmin-activity').nth(3).waitFor();
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            assert.deepEqual(await page.locator('#inbox-list .garmin-activity h2').allTextContents(),
                ['Lake Serene and Bridal Veil Falls with a very long Garmin activity title', 'Snohomish County Hiking', 'Mount Pilchuck', 'Mountaineering']);
            const rowBoxes = await page.locator('#inbox-list .garmin-activity').evaluateAll(rows => rows.map(row => {
                const box = row.getBoundingClientRect(), review = row.querySelector('.garmin-activity-review')!.getBoundingClientRect();
                const title = row.querySelector('h2')!.getBoundingClientRect();
                return { height: box.height, reviewRight: review.right, reviewHeight: review.height, titleRight: title.right, right: box.right };
            }));
            // Desktop rows hold a title and one detail line beside their actions.
            if (width > 550) assert(rowBoxes.slice(1).every(box => box.height <= 72), `${name} rows are not compact: ${JSON.stringify(rowBoxes)}`);
            assert(rowBoxes.every(box => box.titleRight <= box.right && box.reviewRight <= box.right + 0.5), `${name} row content overflows`);
            assert.equal(new Set(rowBoxes.map(box => Math.round(box.reviewRight))).size, 1, `${name} Review buttons are not aligned`);
            assert(await page.locator('#inbox-list .garmin-activity-dismiss[data-unavailable]').evaluate(dismiss => getComputedStyle(dismiss).visibility === 'hidden'));
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            if (name === 'chromium') await page.locator('#inbox-content .garmin-workspace').screenshot({ path: path.join(output, `list-${width}-${theme}.png`) });
            // Dismiss from the list by keyboard, before any peak check: the
            // heading, Check now and status rows hold still; focus moves to the
            // next activity's Review.
            await page.evaluate(() => scrollTo(0, 0));
            const listRows = ['.garmin-heading', '#inbox-check', '.garmin-feedback'];
            const beforeListDismiss = await geometry(listRows);
            await page.evaluate(() => document.querySelector<HTMLElement>('#inbox-list .garmin-activity-dismiss')!.focus({ preventScroll: true }));
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => document.querySelectorAll('#inbox-list .garmin-activity').length === 3);
            await page.locator('#inbox-status').filter({ hasText: /^Lake Serene and Bridal Veil Falls with a very long Garmin activity title, .+ dismissed\.$/ }).waitFor();
            assert(await page.locator('#inbox-undo').isVisible());
            await page.waitForFunction(() => document.activeElement === document.querySelector('#inbox-list .garmin-activity-review'));
            assert(await page.locator('#inbox-review').isHidden(), 'Dismiss from the list does not open the review');
            stable(beforeListDismiss, await geometry(listRows));
            if (name === 'chromium') await page.locator('#inbox-content .garmin-workspace').screenshot({ path: path.join(output, `list-dismissed-${width}-${theme}.png`) });
            // The history shares the grouped rows; its Undo must fit at every width.
            await page.locator('#inbox-history summary').click();
            await page.locator('#inbox-history-list .garmin-activity button').waitFor();
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            if (name === 'chromium') await page.locator('#inbox-history').screenshot({ path: path.join(output, `history-${width}-${theme}.png`) });
            // At 200% zoom rows wrap without clipping or a horizontal scroll.
            await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            const clipped = await page.locator('#inbox-list .garmin-activity').evaluateAll(rows => rows.filter(row => row.scrollWidth > row.clientWidth + 1)
                .map(row => ({ title: row.querySelector('h2')!.textContent, scroll: row.scrollWidth, client: row.clientWidth,
                    parts: [...row.querySelectorAll('*')].map(el => [el.className || el.tagName, Math.round(el.getBoundingClientRect().right)]) })));
            assert.deepEqual(clipped, [], `${name} rows overflow at 200%`);
            if (name === 'chromium') await page.locator('#inbox-content .garmin-workspace').screenshot({ path: path.join(output, `list-${width}-${theme}-2x.png`) });
            await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
            await page.goto(`${origin}/options/inbox.html`);
            await page.locator('.garmin-activity').waitFor();
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            const check = page.locator('#inbox-check'); await check.focus();
            const inboxSelectors = ['#inbox-check', 'h1', '#inbox-list', 'footer'];
            const idle = await geometry(inboxSelectors);
            await check.press('Space'); await page.waitForFunction(() => window.fixture.state.checking);
            stable(idle, await geometry(inboxSelectors));
            await page.waitForFunction(() => document.querySelector('#inbox-status')!.textContent.includes('needs a new API key'));
            stable(idle, await geometry(inboxSelectors));
            assert.equal(await page.locator('.garmin-activity').count(), 1);
            assert(await check.evaluate(el => document.activeElement === el));
            assert(await page.locator('#inbox-update-key').isVisible());
            await check.press('Enter'); assert.equal(await page.evaluate(() => window.fixture.checks), 1);
            if (name === 'chromium') await page.locator('#inbox-content .garmin-workspace').screenshot({ path: path.join(output, `inbox-${width}-${theme}.png`) });
            await page.evaluate(() => {
                window.fixture.holdSettings = true;
                window.fixture.readGate = new Promise(resolve => { window.fixture.releaseSettings = resolve; });
            });
            await page.locator('.garmin-activity-review').click();
            const firstReview = await geometry(['#inbox-open', '#inbox-review-title', '#inbox-history', 'footer']);
            await page.evaluate(() => { window.fixture.holdSettings = false; window.fixture.releaseSettings!(); });
            await page.locator('#inbox-timestamp-row').waitFor();
            stable(firstReview, await geometry(['#inbox-open', '#inbox-review-title', '#inbox-history', 'footer']));
            const reviewStatus = await page.locator('#inbox-review-status').textContent();
            await page.locator('#inbox-done').focus(); await page.locator('#inbox-done').press('Enter');
            await page.waitForFunction(() => document.activeElement!.id === 'inbox-done-confirm');
            if (name === 'chromium') await page.locator('#inbox-review').screenshot({ path: path.join(output, `done-confirm-${width}-${theme}.png`) });
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => document.activeElement!.id === 'inbox-done' && document.querySelector<HTMLElement>('#inbox-done-confirmation')!.hidden);
            assert.equal(await page.locator('#inbox-review-status').textContent(), reviewStatus);
            assert.equal(await page.locator('#inbox-matches input:checked').count(), 1);
            assert.equal(await page.locator('#inbox-matches input:not(:checked)').count(), 1);
            // Dismissal is confirmed beside Check now, with its Undo in the
            // status line: the heading, Check now and status row keep their place
            // from the idle list through dismissed and undone, at 100% and 200%.
            // Dismiss is activated in-page so the tool does not scroll to it.
            const dismissSelectors = ['.garmin-heading', '#inbox-check', '.garmin-feedback'];
            // A Garmin error outranks the dismissal notice; check the notice without one.
            await page.evaluate(() => { window.fixture.state.error = null; });
            await page.locator('#inbox-update-key').waitFor({ state: 'hidden' });
            for (const zoom of [1, 2]) {
                await page.evaluate(value => { document.documentElement.style.zoom = String(value); scrollTo(0, 0); }, zoom);
                if (await page.locator('#inbox-review').isVisible()) await page.evaluate(() => document.querySelector<HTMLElement>('#inbox-back')!.click());
                await page.locator('#inbox-list .garmin-activity').waitFor();
                const listIdle = await geometry(dismissSelectors);
                await page.evaluate(() => document.querySelector<HTMLElement>('#inbox-list .garmin-activity-review')!.click());
                await page.locator('#inbox-review').waitFor();
                await page.evaluate(() => { const dismiss = document.querySelector<HTMLElement>('#inbox-dismiss')!; dismiss.focus({ preventScroll: true }); dismiss.click(); });
                await page.waitForFunction(() => document.querySelectorAll('#inbox-list .garmin-activity').length === 0);
                await page.waitForFunction(() => document.activeElement!.id === 'inbox-check');
                await page.locator('#inbox-status').filter({ hasText: 'dismissed.' }).waitFor();
                assert(await page.locator('#inbox-undo').isVisible(), 'Dismissal offers Undo without opening history');
                const dismissed = await geometry(dismissSelectors);
                // Leaving the review restores focus to Check now, which may scroll a
                // zoomed narrow page; the layout itself must not move.
                listIdle.boxes.forEach((box, i) => {
                    const shift = (measured: Geometry, index: number) => measured.boxes[index].y + measured.scroll[1];
                    assert(Math.abs(shift(listIdle, i) - shift(dismissed, i)) <= 1 && Math.abs(box.x - dismissed.boxes[i].x) <= 1
                        && Math.abs(box.height - dismissed.boxes[i].height) <= 1, `${name} dismissal moved ${dismissSelectors[i]}`);
                });
                // An element screenshot scrolls the page; restore it before measuring again.
                if (name === 'chromium') await page.locator('#inbox-content .garmin-workspace').screenshot({ path: path.join(output, `dismissed-${width}-${theme}-${zoom}x.png`) });
                await page.evaluate(value => scrollTo(0, value), dismissed.scroll[1]);
                stable(dismissed, await geometry(dismissSelectors));
                await page.evaluate(() => document.querySelector<HTMLElement>('#inbox-undo')!.focus({ preventScroll: true }));
                await page.keyboard.press('Enter');
                await page.locator('#inbox-list .garmin-activity').waitFor();
                await page.waitForFunction(() => document.activeElement!.id === 'inbox-check');
                assert(await page.locator('#inbox-undo').isHidden(), 'A used Undo leaves the status line');
                stable(dismissed, await geometry(dismissSelectors));
            }
            await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
            await page.locator('#inbox-list .garmin-activity-review').click();
            const beforeUpdatedMatches = await geometry(['#inbox-refresh', '#inbox-open', '#inbox-history']);
            await page.evaluate(() => { window.fixture.state.items[0].analysis!.matches[0].name = 'Updated Mountain'; });
            await page.locator('#inbox-refresh').filter({ hasText: 'Review updated matches' }).waitFor();
            stable(beforeUpdatedMatches, await geometry(['#inbox-refresh', '#inbox-open', '#inbox-history']));
            assert(await page.locator('#inbox-matches').textContent().then(text => text!.includes('Example Mountain')));
            const refresh = page.locator('#inbox-refresh'); await refresh.focus(); await refresh.press('Enter');
            await page.locator('#inbox-matches').filter({ hasText: 'Updated Mountain' }).waitFor();
            assert(await refresh.evaluate(el => document.activeElement === el));
            const open = page.locator('#inbox-open'); await open.focus();
            const reviewSelectors = ['#inbox-open', '#inbox-refresh', '#inbox-review-title', '#inbox-history', 'footer'];
            const beforeOpen = await geometry(reviewSelectors);
            await open.press('Enter'); await page.waitForFunction(() => document.querySelector('#inbox-open')!.getAttribute('aria-busy') === 'true');
            stable(beforeOpen, await geometry(reviewSelectors)); await open.press('Enter');
            await page.locator('#inbox-saved').waitFor(); stable(beforeOpen, await geometry(reviewSelectors));
            assert.equal(await page.evaluate(() => window.fixture.opens), 1);
            assert.equal(await refresh.getAttribute('aria-disabled'), 'true');
            assert.equal(await page.locator('#inbox-dismiss').getAttribute('aria-disabled'), 'true');
            assert(await open.evaluate(el => document.activeElement === el));
            if (name === 'chromium') await page.screenshot({ path: path.join(output, `review-${width}-${theme}.png`) });
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            await page.goto(`${origin}/options/options.html?disabled#general`);
            await page.waitForFunction(() => document.querySelector<HTMLInputElement>('#garmin-key')?.disabled && !document.getElementById('capture-garmin')!.hidden);
            assert.equal(await page.locator('.side-nav a[href="#capture-garmin"]').evaluate(link => link.closest('li')!.hidden), false);
            if (width === 1180) assert(await page.locator('.side-nav a[href="#capture-garmin"]').isVisible());
            await page.locator('#garmin-disconnect').waitFor({ state: 'visible' });
            assert.equal(await page.evaluate(() => window.fixture.statuses), 0);
            await page.goto(`${origin}/options/inbox.html?disabled`);
            await page.locator('#inbox-disabled').waitFor();
            assert(await page.locator('#inbox-content').isHidden());
            assert.equal(await page.evaluate(() => window.fixture.statuses), 0);
            await page.evaluate(() => window.fixture.setEnabled(true));
            await page.locator('.garmin-activity').waitFor();
            assert(await page.locator('#inbox-disabled').isHidden());
            await page.goto(`${origin}/popup/popup.html?disabled`);
            await page.waitForFunction(() => document.getElementById('state')!.textContent.length > 0);
            assert(await page.locator('.inbox-entry').isHidden());
            await page.evaluate(value => window.fixture.setTheme(value), theme);
            if (name === 'chromium') await page.screenshot({ path: path.join(output, `popup-disabled-${width}-${theme}.png`) });
            await page.evaluate(() => window.fixture.setEnabled(true));
            await page.locator('#activity-inbox').waitFor();
            cases++;
        }
        if (!popupOnly && !navigationOnly) {
            await page.setViewportSize({ width: 390, height: 1000 });
            await page.goto(`${origin}/options/inbox.html`); await page.locator('.garmin-activity').waitFor();
            await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        }
        for (const theme of navigationOnly ? [] : ['light', 'dark']) for (const zoom of [1, 2]) {
            await page.setViewportSize({ width: 390 * zoom, height: 600 * zoom });
            await page.goto(`${origin}/popup/popup.html?theme=${theme}`);
            await page.locator('#inbox-count').filter({ hasText: '1' }).waitFor();
            await page.waitForFunction(() => document.querySelector('#state')!.textContent.length > 0);
            await page.waitForFunction(value => document.documentElement.dataset.bpbTheme === value, theme);
            await page.evaluate(value => {
                document.documentElement.style.zoom = String(value);
                window.fixture.closed = 0;
                window.close = () => { window.fixture.closed!++; };
            }, zoom);
            const sizes = await geometry(['#activity-inbox', '.inbox-entry']);
            assert(sizes.boxes[0].width < sizes.boxes[1].width / 2,
                'Inbox navigation must have a compact Open inbox action, not a full-width menu-like button');
            assert.equal(await page.locator('.inbox-entry h2').textContent(), 'Activity inbox');
            assert.equal(await page.locator('#activity-inbox').textContent(), 'Open inbox');
            assert(await page.locator('.inbox-entry svg[aria-hidden="true"]').isVisible());
            const inbox = page.locator('#activity-inbox'); await inbox.focus();
            const selectors = ['#activity-inbox', '.inbox-entry', '#inbox-count', '.brand', '#state'];
            const before = await geometry(selectors);
            await inbox.hover(); stable(before, await geometry(selectors));
            if (name === 'chromium') await page.screenshot({ path: path.join(output, `popup-${theme}-${zoom}x-idle.png`) });
            // Reviewed activities stay in `pending`; only the queue drives the chip.
            for (const queued of [0, 99, 200, 1]) {
                await page.evaluate(value => {
                    window.fixture.state.queued = value;
                    window.fixture.setEnabled(true);
                }, queued);
                await page.waitForFunction(value => document.querySelector('#activity-inbox')!
                    .getAttribute('aria-label')!.includes(`${value} waiting`), queued);
                stable(before, await geometry(selectors));
                assert.equal(await page.locator('#inbox-count').textContent(), queued > 99 ? '99+' : queued ? String(queued) : '');
                if (queued === 0) {
                    assert(await page.locator('#inbox-count').isHidden(), 'An empty count must not paint an empty badge');
                    if (name === 'chromium') await page.screenshot({ path: path.join(output, `popup-${theme}-${zoom}x-empty.png`) });
                }
            }
            for (const summary of [
                { configured: false, manual: false, queued: 0, text: 'Connect Garmin' },
                { configured: true, manual: true, queued: 0, text: 'ready when you check' },
                { configured: true, manual: false, queued: 200, text: '200 waiting for peak checks' },
            ]) {
                await page.evaluate(value => {
                    Object.assign(window.fixture.state, value);
                    window.fixture.setEnabled(true);
                }, summary);
                await page.locator('#activity-inbox-status').filter({ hasText: summary.text }).waitFor();
                stable(before, await geometry(selectors));
            }
            await page.evaluate(() => {
                window.fixture.state.error = { code: 'key-rejected' };
                window.fixture.setEnabled(true);
            });
            await page.locator('#activity-inbox-status').filter({ hasText: 'Garmin needs a new key' }).waitFor();
            stable(before, await geometry(selectors));
            await inbox.press('Enter');
            await page.waitForFunction(() => document.querySelector('#activity-inbox')!.getAttribute('aria-busy') === 'true');
            stable(before, await geometry(selectors));
            assert(await inbox.evaluate(el => document.activeElement === el));
            await inbox.press('Enter'); await inbox.press('Space');
            await inbox.click({ force: true });
            assert.equal(await page.evaluate(() => window.fixture.opens), 1);
            if (name === 'chromium') await page.screenshot({ path: path.join(output, `popup-${theme}-${zoom}x-pending.png`) });
            await page.evaluate(() => window.fixture.finishOpen!({ ok: false }));
            await page.locator('#activity-inbox-status').filter({ hasText: 'Couldn’t open inbox' }).waitFor();
            stable(before, await geometry(selectors));
            assert(await inbox.evaluate(el => document.activeElement === el));
            if (name === 'chromium') await page.screenshot({ path: path.join(output, `popup-${theme}-${zoom}x-error.png`) });
            await inbox.press('Space');
            await page.waitForFunction(() => document.querySelector('#activity-inbox')!.getAttribute('aria-busy') === 'true');
            stable(before, await geometry(selectors));
            assert.equal(await page.evaluate(() => window.fixture.opens), 2);
            await page.evaluate(() => window.fixture.finishOpen!({ ok: true }));
            await page.waitForFunction(() => window.fixture.closed === 1);
            stable(before, await geometry(selectors));
            assert.equal(await page.evaluate(() => window.fixture.captures), 0);
            assert.equal(await page.evaluate(() => document.documentElement.dataset.bpbTheme), theme);
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            await page.evaluate(() => window.fixture.setEnabled(false));
            await page.locator('.inbox-entry').waitFor({ state: 'hidden' });
            await page.locator('#open-settings').focus(); await page.keyboard.press('Tab');
            assert.equal(await inbox.evaluate(el => document.activeElement === el), false);
            cases++;
        }
        assert.deepEqual(errors, []);
        console.log(`${name} ${browser.version()}: ${navigationOnly ? 'delayed Garmin deep links, Inbox Back/Forward and Settings return; both themes at 1180×1000 and 390×1000' : `${popupOnly ? 'popup' : 'settings and inbox'}; popup counts, pending/rejection/retry/success, duplicate activation and focus; both themes at 390×600 CSS px, 100%/200% CSS zoom`}. Hidden DOM/CSS; transport/session replies and popup dismissal stubbed.`);
        await context.close();
    }
    assert.equal(cases, popupOnly || navigationOnly ? 8 : 16); console.log(`Garmin UI checks passed: ${cases} cases. Images: ${output}`);
} finally {
    const closed = await Promise.allSettled(browsers.reverse().map(browser => browser.close()));
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await certificate!.remove();
    assert(closed.every(result => result.status === 'fulfilled'), 'Browser teardown failed');
}
