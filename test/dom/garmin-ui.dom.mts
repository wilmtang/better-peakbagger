/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Garmin in the built Settings, Activity inbox and popup pages: connecting,
// recovering, reviewing and dismissing without the page moving. The worker's
// replies are stubbed; native permission prompts and real Garmin or Peakbagger
// sessions need separate verification.

import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { defineDomSuite, type DomCase, type DomContext } from '../../scripts/dom-tier.mts';
import { assertSettingsHierarchy, readSettingsHierarchy } from '../../scripts/verify-settings-navigation.mts';
import { settingsSchema } from '../../src/settings/settings-schema.ts';
import { initSectionNav } from '../../src/ui/section-nav.ts';

interface Activity {
    id: string; owner: string; cid: string; phase: string; saved: unknown[]; handoff?: boolean;
    summary: { date: string; type: string; name?: string; localStart?: string };
    analysis: { matches: { id: number; name: string; classification: string }[]; hasTimestamps: boolean } | null;
}
interface GarminState {
    configured: boolean; enabled: boolean; pending: number; queued?: number; manual?: boolean; checking?: boolean; cid: string | null;
    items: Activity[]; history: unknown[]; connectedDate: string;
    error?: { code: string; message?: string } | null; peakbaggerBlocked?: { code: string };
}
interface Fixture {
    /** Whether connecting and allowing access succeed. */
    accepts: boolean;
    counts: { check: number; connect: number; access: number; open: number; capture: number; status: number; close: number };
    state: GarminState;
    /** Holds every settings read until released. */
    holdSettings(): void;
    releaseSettings: (() => void) | null;
    finishOpen(result: { ok: boolean }): void;
    /** Ends the worker request in progress, if there is one. */
    finishWork: (() => void) | null;
    setTheme(theme: string): void;
    setEnabled(enabled: boolean): void;
}
type FixtureWindow = Window & { fixture: Fixture };
/** The page's starting state, named in its query so that it survives navigation. */
type Start = '' | 'held-settings' | 'not-connected' | 'queued' | 'several' | 'disabled';

function installGarmin(defaults: Record<string, unknown>) {
    type Listener = (changes: Record<string, unknown>, area: string) => void;
    const query = new URLSearchParams(location.search), start = query.get('start') ?? '';
    const settings: Record<string, unknown> = { ...defaults, theme: query.get('theme') ?? defaults.theme, removeGpxTimestamps: true, ...(start === 'disabled' ? { enableGarminInbox: false } : {}) };
    const listeners: Listener[] = [];
    const activity: Activity = { id: '123', owner: '1234', cid: '5678', phase: 'ready', saved: [], summary: { date: '2026-10-23', type: 'hiking' },
        analysis: { hasTimestamps: true, matches: [{ id: 123, name: 'Example Mountain', classification: 'strong' }, { id: 124, name: 'Example Ridge', classification: 'probable' }] } };
    const state: GarminState = { configured: true, enabled: true, pending: 1, cid: '5678', items: [activity], history: [], connectedDate: '2026-10-23' };
    if (location.pathname.endsWith('/popup/popup.html')) state.queued = 1;
    if (start === 'not-connected') Object.assign(state, { configured: false, enabled: false, pending: 0, cid: null, items: [] });
    if (start === 'queued') {
        Object.assign(activity, { analysis: null, phase: 'waiting' });
        Object.assign(state, { queued: 1, peakbaggerBlocked: { code: 'cloudflare' } });
    }
    // Several activities, listed out of order, in each state a row can show.
    if (start === 'several') Object.assign(state, { queued: 1, items: [
        { ...activity, id: '201', phase: 'no-matches', analysis: null, summary: { date: '2026-11-02', localStart: '2026-11-02 07:30:00', type: 'mountaineering' } },
        { ...activity, id: '204', phase: 'waiting', analysis: null, summary: { date: '2026-11-04', localStart: '2026-11-04 06:15:00', type: 'hiking', name: 'Lake Serene and Bridal Veil Falls with a very long Garmin activity title' } },
        { ...activity, id: '203', summary: { date: '2026-11-03', localStart: '2026-11-03 14:10:00', type: 'hiking', name: 'Snohomish County Hiking' } },
        { ...activity, id: '202', handoff: true, summary: { date: '2026-11-02', localStart: '2026-11-02 13:00:00', type: 'mountaineering', name: 'Mount Pilchuck' } },
    ] });

    let settingsRead: Promise<void> = Promise.resolve();
    const counts = { check: 0, connect: 0, access: 0, open: 0, capture: 0, status: 0, close: 0 };
    const fixture: Fixture = {
        accepts: true, counts, state, releaseSettings: null, finishOpen: () => {}, finishWork: null,
        holdSettings() { settingsRead = new Promise(resolve => { fixture.releaseSettings = () => { fixture.releaseSettings = null; resolve(); }; }); },
        setTheme(theme) { settings.theme = theme; document.documentElement.dataset.bpbTheme = theme; },
        setEnabled(enabled) {
            settings.enableGarminInbox = enabled;
            for (const listener of listeners) listener({ bpbSettings: { newValue: settings } }, 'sync');
        },
    };
    if (start === 'held-settings') fixture.holdSettings();
    window.close = () => { counts.close++; };
    // The inbox reads the worker's state every 2.5 seconds. Reading it sooner
    // keeps the cases that wait for several reads short; nothing else changes.
    const startInterval = window.setInterval.bind(window);
    window.setInterval = ((handler: () => void, delay?: number) => startInterval(handler, delay === 2500 ? 100 : delay)) as typeof window.setInterval;
    // Pending until the case has seen it, however slow the machine.
    const work = () => new Promise<void>(resolve => { fixture.finishWork = () => { fixture.finishWork = null; resolve(); }; });
    const refuse = (message: string) => ({ ok: false, error: { message } });
    const sendMessage = async (message: { type: string; patch?: object; id?: string }) => {
        switch (message.type) {
        case 'SETTINGS_PATCH': Object.assign(settings, message.patch); return { ok: true, settings };
        case 'CAPTURE_STATUS': return null;
        case 'CAPTURE_START': counts.capture++; break;
        case 'GARMIN_STATUS': counts.status++; break;
        case 'GARMIN_INBOX_OPEN': counts.open++; return new Promise(resolve => { fixture.finishOpen = resolve; });
        case 'GARMIN_DISMISS': {
            const dismissed = state.items.find(item => item.id === message.id)!;
            state.items = state.items.filter(item => item !== dismissed);
            state.history = [{ id: dismissed.id, date: dismissed.summary.date, dismissed: true, undoAvailable: true }];
            break;
        }
        case 'GARMIN_UNDO': state.items = [activity]; state.history = []; break;
        case 'GARMIN_OPEN_DRAFTS': counts.open++; await work(); activity.handoff = true; break;
        case 'GARMIN_CONNECT':
            counts.connect++;
            await work();
            if (!fixture.accepts) return refuse('Garmin didn’t accept this key. Copy the full key or get a new one.');
            Object.assign(state, { configured: true, enabled: true });
            break;
        case 'GARMIN_ACCESS':
            counts.access++;
            await work();
            if (!fixture.accepts) return refuse('Garmin access was not granted.');
            state.error = null;
            break;
        case 'GARMIN_CHECK':
            counts.check++;
            state.checking = true;
            void work().then(() => Object.assign(state, { checking: false,
                error: { code: 'key-rejected', message: 'Garmin needs a new API key. Imports paused; your drafts are safe.' } }));
            break;
        }
        return { ok: true, ...structuredClone(state) };
    };
    const api = {
        permissions: { request: async () => true },
        storage: {
            sync: { get: async () => { await settingsRead; return { bpbSettings: settings }; } },
            local: { get: async () => ({ bpbDeviceSettings: { schemaVersion: 1, settings } }) },
            onChanged: { addListener: (listener: Listener) => listeners.push(listener), removeListener() {} },
        },
        tabs: { query: async () => [{ id: 1, url: 'https://www.peakbagger.com/default.aspx' }], getCurrent: async () => ({ id: 1 }) },
        runtime: { sendMessage },
    };
    Object.assign(window, { fixture, chrome: api, browser: api });
}

type Theme = 'light' | 'dark';
interface Layout { theme: Theme; width: number }

const prepare = async ({ page, route }: DomContext) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(installGarmin, settingsSchema.DEFAULTS as unknown as Record<string, unknown>);
    // Other sections keep their markup and styles while their controllers stay
    // idle. Navigation stays real: without it, landing on Garmin after it
    // appears late would not be tested.
    await route('/dist/options/options.js', `(${initSectionNav})();`, 'text/javascript');
};
const openPage = async ({ open }: DomContext, file: string, start: Start, hash = '') => open(`/dist/${file}?start=${start}${hash}`);
const setTheme = (page: Page, theme: Theme) => page.evaluate(value => (window as unknown as FixtureWindow).fixture.setTheme(value), theme);
const setZoom = (page: Page, zoom: number) => page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
const setEnabled = (page: Page, enabled: boolean) => page.evaluate(value => (window as unknown as FixtureWindow).fixture.setEnabled(value), enabled);
const setAccepts = (page: Page, accepts: boolean) => page.evaluate(value => { (window as unknown as FixtureWindow).fixture.accepts = value; }, accepts);
/** Changes the worker's state. Settings and the popup only read it again when told to. */
const setState = (page: Page, patch: Partial<GarminState>, announce = false) => page.evaluate(([values, notify]) => {
    const { fixture } = window as unknown as FixtureWindow;
    Object.assign(fixture.state, values);
    if (notify) fixture.setEnabled(true);
}, [patch, announce] as const);
const finishWork = async (page: Page) => {
    await page.waitForFunction(() => Boolean((window as unknown as FixtureWindow).fixture.finishWork));
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.finishWork!());
};
const count = (page: Page, key: keyof Fixture['counts']) => page.evaluate(name => (window as unknown as FixtureWindow).fixture.counts[name], key);
const isFocused = (page: Page, selector: string) => page.locator(selector).evaluate(element => element === document.activeElement);
const waitForFocus = (page: Page, id: string) => page.waitForFunction(expected => document.activeElement?.id === expected, id);
const waitForBusy = (page: Page, selector: string) => page.waitForFunction(target => document.querySelector(target)!.getAttribute('aria-busy') === 'true', selector);
const waitForText = (page: Page, selector: string, hasText: string | RegExp) => page.locator(selector).filter({ hasText }).waitFor();
const pageFits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const contentFits = (page: Page) => page.locator('.content').evaluate(content => content.scrollWidth <= content.clientWidth + 1);

const readGeometry = (page: Page, selectors: string[]) => page.evaluate(targets => ({
    scroll: [scrollX, scrollY, document.querySelector('.content')?.scrollTop ?? 0],
    boxes: targets.map(selector => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
        return { selector, x, y, width, height };
    }),
}), selectors);
type Geometry = Awaited<ReturnType<typeof readGeometry>>;
/** Measures now; the returned check fails if anything measured has moved since. */
const watchGeometry = async (page: Page, selectors: string[]) => {
    const before = await readGeometry(page, selectors);
    const check = async (label: string) => {
        const after = await readGeometry(page, selectors);
        assert.deepEqual(after.scroll, before.scroll, `${label} moved the reading position`);
        before.boxes.forEach((box, index) => {
            for (const key of ['x', 'y', 'width', 'height'] as const)
                assert.ok(Math.abs(box[key] - after.boxes[index]![key]) <= 1, `${label} moved ${box.selector} ${key}: ${box[key]} → ${after.boxes[index]![key]}`);
        });
    };
    return Object.assign(check, { before });
};

const LANDING = ['#capture-garmin', '.content', '.side-nav'];
/** Garmin is hidden until settings arrive, then the fragment must still land on it. */
const waitForLanding = async (page: Page, { held }: { held: boolean }) => {
    if (held) {
        await page.waitForFunction(() => Boolean((window as unknown as FixtureWindow).fixture.releaseSettings));
        assert.equal(await page.locator('#capture-garmin').isHidden(), true, 'the fragment target stays hidden until settings resolve');
        await page.evaluate(() => (window as unknown as FixtureWindow).fixture.releaseSettings!());
    }
    await page.waitForFunction(() => {
        const content = document.querySelector<HTMLElement>('.content'), target = document.getElementById('capture-garmin');
        if (!content || !target || target.hidden || content.scrollTop <= 0 || content.style.scrollBehavior !== '') return false;
        const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
        return Math.abs(target.getBoundingClientRect().top - content.getBoundingClientRect().top - margin) <= 1
            && document.querySelector('.side-nav [aria-current]')?.getAttribute('href') === '#capture-garmin';
    });
};

const navigationCase = async (context: DomContext, { theme }: Layout) => {
    const { page } = context;
    await openPage(context, 'options/options.html', 'held-settings', '#capture-garmin');
    await waitForLanding(page, { held: true });
    await setTheme(page, theme);
    await page.locator('.garmin-inbox-link').click();
    await page.locator('.garmin-activity').waitFor();
    await page.goBack();
    await waitForLanding(page, { held: true });
    await setTheme(page, theme);
    const landed = await watchGeometry(page, LANDING);
    await setEnabled(page, true);
    await landed('a settings update');
    // Later preference updates must not steal the reader's position.
    await page.locator('.content').evaluate(content => content.scrollTo({ top: content.scrollTop + 100, behavior: 'instant' }));
    const scrolled = await watchGeometry(page, LANDING);
    await setEnabled(page, true);
    await scrolled('a settings update after scrolling');
    await page.goForward();
    await page.locator('.garmin-activity').waitFor();
    await page.locator('.garmin-brand a').click();
    await waitForLanding(page, { held: false });
    await setTheme(page, theme);
    for (const zoom of [1, 2]) {
        await setZoom(page, zoom);
        assertSettingsHierarchy(await page.evaluate(readSettingsHierarchy));
    }
};

const checkTypeChoice = async (page: Page, label: string) => {
    const types = page.locator('#garmin-types');
    await types.scrollIntoViewIfNeeded();
    const still = await watchGeometry(page, ['#garmin-types', '#garmin-save', '#garmin-scope-note']);
    for (const value of ['all', 'walking']) {
        await types.selectOption(value);
        await still(`${label}: choosing ${value} activities`);
    }
};

const settingsCase = async (context: DomContext, { theme, width }: Layout) => {
    const { page } = context;
    await openPage(context, 'options/options.html', '', '#capture-garmin');
    await waitForText(page, '#garmin-key-status', 'Connected on this device');
    await setTheme(page, theme);
    assert.equal(await page.getByRole('button', { name: 'Enable Garmin drafts', exact: true }).count(), 0, 'connecting must not leave a second step');
    assert.equal(await page.locator('#garmin-enable').count(), 0);
    const heights = await page.evaluate(() => ['#garmin-connect', '#garmin-save', '#settings-backup-export']
        .map(selector => document.querySelector(selector)!.getBoundingClientRect().height));
    assert.ok(heights.every(height => height >= 32 && height <= 36) && Math.max(...heights) - Math.min(...heights) <= 1,
        `Garmin actions share the compact settings button size: ${heights}`);
    const connect = page.locator('#garmin-connect'), key = page.locator('#garmin-key'), showKey = page.locator('#garmin-show-key');
    assert.equal(await connect.evaluate(button => button.classList.contains('primary')), false, 'reconnecting is a secondary action');

    const entry = await watchGeometry(page, ['#garmin-key', '#garmin-show-key']);
    await showKey.click();
    assert.equal(await key.getAttribute('type'), 'text');
    await entry('showing the key');
    await showKey.click();
    await entry('hiding the key');

    await key.fill('fictional-demo-key-for-layout');
    await setAccepts(page, false);
    await connect.focus();
    const connection = await watchGeometry(page, ['#garmin-connect', '#capture-garmin h3', '#garmin-preferences']);
    await connect.press('Enter');
    await waitForBusy(page, '#garmin-connect');
    await connection('a pending connection');
    await connect.press('Enter');
    await finishWork(page);
    await waitForText(page, '#garmin-key-status', 'Garmin didn’t accept');
    await connection('a rejected key');
    assert.equal(await count(page, 'connect'), 1, 'a pending connection ignores repeated activation');
    assert.equal(await isFocused(page, '#garmin-connect'), true);
    await setAccepts(page, true);
    await connect.press('Enter');
    await waitForBusy(page, '#garmin-connect');
    await connection('a retried connection');
    await finishWork(page);
    await waitForText(page, '#garmin-key-status', 'Connected on this device');
    await connection('an accepted key');
    assert.equal(await count(page, 'connect'), 2);
    assert.equal(await isFocused(page, '#garmin-connect'), true);

    assert.equal(await page.locator('.garmin-key-label a').getAttribute('href'), 'https://connect.garmin.com/app/settings/personalApiToken');
    await page.locator('#garmin-frequency').selectOption('0');
    assert.equal(await page.locator('#garmin-recent-help').textContent(), 'How far back Check now looks.');
    const types = page.locator('#garmin-types');
    assert.equal(await types.inputValue(), 'walking');
    assert.equal(await types.locator('option:checked').textContent(), 'Mountain activities');
    assert.match(await page.locator('label[for="garmin-types"] small').textContent() ?? '', /rock climbing, mountaineering and backcountry skiing/);
    await checkTypeChoice(page, '100%');
    const save = page.locator('#garmin-save');
    await save.focus();
    const saving = await watchGeometry(page, ['#garmin-save', '#garmin-scope-note', '#garmin-preferences > details']);
    await save.press('Enter');
    await waitForText(page, '#garmin-settings-status', 'Preferences saved.');
    await saving('saving');
    if (width === 1180) {
        await setZoom(page, 2);
        await types.scrollIntoViewIfNeeded();
        assert.equal(await contentFits(page), true, 'the activity description wraps at 200%');
        await checkTypeChoice(page, '200%');
        await page.evaluate(() => { document.documentElement.style.zoom = ''; });
    }

    // Lost browser access has its own recovery action.
    await setState(page, { error: { code: 'permission', message: 'Allow Garmin access to continue.' } }, true);
    const access = page.locator('#garmin-access');
    await access.waitFor({ state: 'visible' });
    await access.focus();
    const recovery = await watchGeometry(page, ['#garmin-access', '#garmin-save', '.garmin-inbox-link', '#garmin-preferences > details']);
    await setAccepts(page, false);
    await access.press('Enter');
    await waitForBusy(page, '#garmin-access');
    await recovery('a pending access request');
    await access.press('Enter');
    await finishWork(page);
    await waitForText(page, '#garmin-settings-status', 'Garmin access was not granted.');
    await recovery('refused access');
    assert.equal(await count(page, 'access'), 1, 'a pending access request ignores repeated activation');
    assert.equal(await isFocused(page, '#garmin-access'), true);
    await setAccepts(page, true);
    await access.press('Enter');
    await finishWork(page);
    await waitForText(page, '#garmin-settings-status', 'Garmin drafts enabled.');
    assert.equal(await access.isHidden(), true, 'restored access removes its recovery action');
    assert.equal(await count(page, 'access'), 2);

    await page.locator('#garmin-preferences > details').evaluate(details => { (details as HTMLDetailsElement).open = true; });
    const status = await page.locator('#garmin-settings-status').textContent();
    await page.locator('#garmin-delete').focus();
    await page.locator('#garmin-delete').press('Enter');
    await waitForFocus(page, 'garmin-delete-confirm');
    assert.match(await page.locator('#garmin-delete-confirmation-title').textContent() ?? '', /^Delete \d+ local Garmin draft/);
    await page.keyboard.press('Escape');
    await waitForFocus(page, 'garmin-delete');
    assert.equal(await page.locator('#garmin-delete-confirmation').isHidden(), true);
    assert.equal(await page.locator('#garmin-settings-status').textContent(), status, 'canceling changes nothing');
};

const setupCase = async (context: DomContext, { theme, width }: Layout) => {
    const { page } = context, connect = page.locator('#garmin-connect');
    const needsSignIn = 'Open Peakbagger and sign in to prepare';
    await openPage(context, 'options/options.html', 'not-connected', '#capture-garmin');
    await waitForText(page, '#garmin-key-status', 'Not connected');
    await setTheme(page, theme);
    await page.locator('#garmin-key').fill('fictional-first-connection-key');
    await connect.focus();
    const setup = await watchGeometry(page, ['#garmin-connect', '#capture-garmin h3', '.garmin-key-form']);
    await connect.press('Enter');
    await waitForBusy(page, '#garmin-connect');
    await setup('a pending first connection');
    await connect.press('Enter');
    await finishWork(page);
    await waitForText(page, '#garmin-settings-status', needsSignIn);
    assert.equal(await count(page, 'connect'), 1);
    assert.equal(await page.evaluate(() => (window as unknown as FixtureWindow).fixture.state.enabled), true);
    assert.equal(await page.locator('#garmin-enable').count(), 0);
    assert.equal(await isFocused(page, '#garmin-connect'), true);
    await setup('a first connection');
    for (const zoom of width === 1180 ? [1, 2] : [1]) {
        await setZoom(page, zoom);
        await page.locator('#garmin-save').scrollIntoViewIfNeeded();
        await setState(page, { cid: null }, true);
        await waitForText(page, '#garmin-settings-status', needsSignIn);
        const binding = await watchGeometry(page, ['#garmin-save', '.garmin-inbox-link', '#garmin-preferences > details']);
        await setState(page, { cid: '5678' }, true);
        await waitForText(page, '#garmin-settings-status', 'Garmin drafts enabled.');
        await binding('signing in to Peakbagger');
        assert.equal(await contentFits(page), true);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.bpbTheme), theme);
    }
};

const queuedCase = async (context: DomContext, { theme }: Layout) => {
    const { page } = context, why = page.locator('#inbox-why-peakbagger'), note = page.locator('#inbox-why-peakbagger-note');
    await openPage(context, 'options/inbox.html', 'queued');
    await waitForText(page, '#inbox-queue', '1 activity waiting');
    await setTheme(page, theme);
    assert.match(await page.locator('#inbox-status').textContent() ?? '', /human check/);
    assert.equal(await page.locator('#inbox-resume-peaks').isVisible(), true);
    const queued = await watchGeometry(page, ['#inbox-check', 'h1', '#inbox-list', 'footer']);
    await setState(page, { peakbaggerBlocked: { code: 'rate-limit' } });
    await waitForText(page, '#inbox-status', 'asked us to wait');
    await queued('a new reason for waiting');

    // The info button joins the reserved recovery line without growing it: the
    // list does not move as the queue empties and refills.
    const listTop = () => page.evaluate(() => document.querySelector('#inbox-list')!.getBoundingClientRect().top + scrollY);
    const queuedTop = await listTop();
    await setState(page, { queued: 0 });
    await page.locator('#inbox-resume').waitFor({ state: 'hidden' });
    assert.ok(Math.abs(await listTop() - queuedTop) <= 1, 'an empty queue line moved the list');
    await setState(page, { queued: 1 });
    await why.waitFor();
    const target = await why.boundingBox();
    assert.ok(target && target.width >= 24 && target.height >= 24, 'the info button is below the 24px target size');

    // Opening is a requested expansion: the button and everything above it hold still.
    const closed = await watchGeometry(page, ['.garmin-heading', '#inbox-check', '#inbox-why-peakbagger']);
    await why.focus();
    await page.keyboard.press('Enter');
    await note.waitFor();
    assert.equal(await why.getAttribute('aria-expanded'), 'true');
    await closed('opening the note');
    assert.equal(await pageFits(page), true);
    await page.keyboard.press('Escape');
    await note.waitFor({ state: 'hidden' });
    assert.equal(await isFocused(page, '#inbox-why-peakbagger'), true, 'Escape keeps focus on the info button');
    await closed('closing the note');
    // If the queue drains while the note is open and focused, both close and focus moves on.
    await page.keyboard.press('Enter');
    await note.waitFor();
    await setState(page, { queued: 0 });
    await page.locator('#inbox-resume').waitFor({ state: 'hidden' });
    assert.equal(await note.isHidden(), true);
    await waitForFocus(page, 'inbox-check');
    await setState(page, { queued: 1 });
    await why.waitFor();
};

// Newest first, one compact row per activity, with every Review in the same
// column whether or not the activity can be dismissed.
const listCase = async (context: DomContext, { theme, width }: Layout) => {
    const { page } = context, rows = page.locator('#inbox-list .garmin-activity');
    const longTitle = 'Lake Serene and Bridal Veil Falls with a very long Garmin activity title';
    await openPage(context, 'options/inbox.html', 'several');
    await rows.nth(3).waitFor();
    await setTheme(page, theme);
    assert.deepEqual(await rows.locator('h2').allTextContents(), [longTitle, 'Snohomish County Hiking', 'Mount Pilchuck', 'Mountaineering']);
    const boxes = await rows.evaluateAll(elements => elements.map(row => {
        const box = row.getBoundingClientRect();
        return { height: box.height, right: box.right, title: row.querySelector('h2')!.getBoundingClientRect().right,
            review: row.querySelector('.garmin-activity-review')!.getBoundingClientRect().right };
    }));
    // Desktop rows hold a title and one detail line beside their actions.
    if (width > 550) assert.ok(boxes.slice(1).every(box => box.height <= 72), `rows are not compact: ${JSON.stringify(boxes)}`);
    assert.ok(boxes.every(box => box.title <= box.right && box.review <= box.right + 0.5), `row content overflows: ${JSON.stringify(boxes)}`);
    assert.equal(new Set(boxes.map(box => Math.round(box.review))).size, 1, `Review buttons are not aligned: ${JSON.stringify(boxes)}`);
    assert.equal(await page.locator('#inbox-list .garmin-activity-dismiss[data-unavailable]').evaluate(button => getComputedStyle(button).visibility), 'hidden');
    assert.equal(await pageFits(page), true);

    // Dismissing from the list holds the heading, Check now and status row
    // still, and moves focus to the next activity's Review.
    await page.evaluate(() => scrollTo(0, 0));
    const dismissing = await watchGeometry(page, ['.garmin-heading', '#inbox-check', '.garmin-feedback']);
    await page.locator('#inbox-list .garmin-activity-dismiss').first().evaluate(button => (button as HTMLElement).focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#inbox-list .garmin-activity').length === 3);
    await waitForText(page, '#inbox-status', new RegExp(`^${longTitle}, .+ dismissed\\.$`));
    assert.equal(await page.locator('#inbox-undo').isVisible(), true);
    await page.waitForFunction(() => document.activeElement === document.querySelector('#inbox-list .garmin-activity-review'));
    assert.equal(await page.locator('#inbox-review').isHidden(), true, 'dismissing from the list does not open the review');
    await dismissing('dismissing from the list');

    // The history shares the grouped rows; its Undo must fit at every width.
    await page.locator('#inbox-history summary').click();
    await page.locator('#inbox-history-list .garmin-activity button').waitFor();
    assert.equal(await pageFits(page), true);
    await setZoom(page, 2);
    assert.equal(await pageFits(page), true);
    assert.deepEqual(await rows.evaluateAll(elements => elements.filter(row => row.scrollWidth > row.clientWidth + 1)
        .map(row => ({ title: row.querySelector('h2')!.textContent, scroll: row.scrollWidth, client: row.clientWidth }))), [], 'rows wrap at 200%');
};

// Dismissal is confirmed beside Check now, with its Undo in the status line:
// nothing above the list moves from idle through dismissed and undone.
const checkDismissal = async (page: Page, zoom: number) => {
    const selectors = ['.garmin-heading', '#inbox-check', '.garmin-feedback'];
    await page.evaluate(value => { document.documentElement.style.zoom = String(value); scrollTo(0, 0); }, zoom);
    // Activated in the page, so the tool does not scroll to it first.
    const activate = (selector: string) => page.evaluate(target => {
        const element = document.querySelector<HTMLElement>(target)!;
        element.focus({ preventScroll: true });
        element.click();
    }, selector);
    if (await page.locator('#inbox-review').isVisible()) await page.evaluate(() => document.querySelector<HTMLElement>('#inbox-back')!.click());
    await page.locator('#inbox-list .garmin-activity').waitFor();
    const idle = await readGeometry(page, selectors);
    await page.evaluate(() => document.querySelector<HTMLElement>('#inbox-list .garmin-activity-review')!.click());
    await page.locator('#inbox-review').waitFor();
    await activate('#inbox-dismiss');
    await page.waitForFunction(() => document.querySelectorAll('#inbox-list .garmin-activity').length === 0);
    await waitForFocus(page, 'inbox-check');
    await waitForText(page, '#inbox-status', 'dismissed.');
    assert.equal(await page.locator('#inbox-undo').isVisible(), true, 'dismissal offers Undo without opening history');
    const dismissed = await watchGeometry(page, selectors);
    // Returning focus to Check now may scroll a zoomed narrow page; the layout
    // itself must not move, so compare positions in the document.
    const top = (measured: Geometry, index: number) => measured.boxes[index]!.y + measured.scroll[1]!;
    idle.boxes.forEach((box, index) => {
        const after = dismissed.before.boxes[index]!;
        assert.ok(Math.abs(top(idle, index) - top(dismissed.before, index)) <= 1 && Math.abs(box.x - after.x) <= 1 && Math.abs(box.height - after.height) <= 1,
            `dismissal moved ${box.selector} at ${zoom}x: ${JSON.stringify({ idle, dismissed: dismissed.before })}`);
    });
    await page.evaluate(() => document.querySelector<HTMLElement>('#inbox-undo')!.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await page.locator('#inbox-list .garmin-activity').waitFor();
    await waitForFocus(page, 'inbox-check');
    assert.equal(await page.locator('#inbox-undo').isHidden(), true, 'a used Undo leaves the status line');
    await dismissed(`undoing at ${zoom}x`);
};

const reviewCase = async (context: DomContext, { theme }: Layout) => {
    const { page } = context, check = page.locator('#inbox-check');
    await openPage(context, 'options/inbox.html', '');
    await page.locator('.garmin-activity').waitFor();
    await setTheme(page, theme);
    await check.focus();
    const idle = await watchGeometry(page, ['#inbox-check', 'h1', '#inbox-list', 'footer']);
    await check.press('Space');
    await page.waitForFunction(() => (window as unknown as FixtureWindow).fixture.state.checking);
    await idle('a pending check');
    await finishWork(page);
    await waitForText(page, '#inbox-status', 'needs a new API key');
    await idle('a failed check');
    assert.equal(await page.locator('.garmin-activity').count(), 1);
    assert.equal(await isFocused(page, '#inbox-check'), true);
    assert.equal(await page.locator('#inbox-update-key').isVisible(), true);
    await check.press('Enter');
    assert.equal(await count(page, 'check'), 1, 'a rejected key cannot be checked again');

    // The review opens before settings are read; what they add takes no new room.
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.holdSettings());
    await page.locator('.garmin-activity-review').click();
    const opened = await watchGeometry(page, ['#inbox-open', '#inbox-review-title', '#inbox-history', 'footer']);
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.releaseSettings!());
    await page.locator('#inbox-timestamp-row').waitFor();
    await opened('the timestamp choice');
    const status = await page.locator('#inbox-review-status').textContent();
    await page.locator('#inbox-done').focus();
    await page.locator('#inbox-done').press('Enter');
    await waitForFocus(page, 'inbox-done-confirm');
    await page.keyboard.press('Escape');
    await waitForFocus(page, 'inbox-done');
    assert.equal(await page.locator('#inbox-done-confirmation').isHidden(), true);
    assert.equal(await page.locator('#inbox-review-status').textContent(), status);
    assert.equal(await page.locator('#inbox-matches input:checked').count(), 1);
    assert.equal(await page.locator('#inbox-matches input:not(:checked)').count(), 1);

    // A Garmin error outranks the dismissal notice, so clear it first.
    await setState(page, { error: null });
    await page.locator('#inbox-update-key').waitFor({ state: 'hidden' });
    for (const zoom of [1, 2]) await checkDismissal(page, zoom);

    // New matches wait for a choice instead of replacing what is being read.
    await setZoom(page, 1);
    await page.locator('#inbox-list .garmin-activity-review').click();
    const refresh = page.locator('#inbox-refresh'), open = page.locator('#inbox-open'), matches = page.locator('#inbox-matches');
    const updating = await watchGeometry(page, ['#inbox-refresh', '#inbox-open', '#inbox-history']);
    await page.evaluate(() => { (window as unknown as FixtureWindow).fixture.state.items[0]!.analysis!.matches[0]!.name = 'Updated Mountain'; });
    await waitForText(page, '#inbox-refresh', 'Review updated matches');
    await updating('an updated match');
    assert.match(await matches.textContent() ?? '', /Example Mountain/);
    await refresh.focus();
    await refresh.press('Enter');
    await waitForText(page, '#inbox-matches', 'Updated Mountain');
    assert.equal(await isFocused(page, '#inbox-refresh'), true);

    await open.focus();
    const opening = await watchGeometry(page, ['#inbox-open', '#inbox-refresh', '#inbox-review-title', '#inbox-history', 'footer']);
    await open.press('Enter');
    await waitForBusy(page, '#inbox-open');
    await opening('opening drafts');
    await open.press('Enter');
    await finishWork(page);
    await page.locator('#inbox-saved').waitFor();
    await opening('opened drafts');
    assert.equal(await count(page, 'open'), 1, 'opening drafts ignores repeated activation');
    assert.equal(await refresh.getAttribute('aria-disabled'), 'true');
    assert.equal(await page.locator('#inbox-dismiss').getAttribute('aria-disabled'), 'true');
    assert.equal(await isFocused(page, '#inbox-open'), true);
    assert.equal(await pageFits(page), true);
};

const disabledCase = async (context: DomContext, { width }: Layout) => {
    const { page } = context, link = page.locator('.side-nav a[href="#capture-garmin"]');
    await openPage(context, 'options/options.html', 'disabled', '#general');
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('#garmin-key')?.disabled && !document.getElementById('capture-garmin')!.hidden);
    assert.equal(await link.evaluate(element => element.closest('li')!.hidden), false);
    if (width === 1180) assert.equal(await link.isVisible(), true);
    await page.locator('#garmin-disconnect').waitFor({ state: 'visible' });
    assert.equal(await count(page, 'status'), 0);

    await openPage(context, 'options/inbox.html', 'disabled');
    await page.locator('#inbox-disabled').waitFor();
    assert.equal(await page.locator('#inbox-content').isHidden(), true);
    assert.equal(await count(page, 'status'), 0, 'a disabled inbox asks for nothing');
    await setEnabled(page, true);
    await page.locator('.garmin-activity').waitFor();
    assert.equal(await page.locator('#inbox-disabled').isHidden(), true);

    await openPage(context, 'popup/popup.html', 'disabled');
    await waitForText(page, '#state', /\S/);
    assert.equal(await page.locator('.inbox-entry').isHidden(), true);
    await setEnabled(page, true);
    await page.locator('#activity-inbox').waitFor();
};

const popupCase = (theme: Theme, zoom: number): DomCase => ({
    name: `the popup's inbox entry keeps its place through counts, errors and opening, ${theme} ${zoom}x`,
    viewport: { width: 390 * zoom, height: 600 * zoom },
    async run(context) {
        const { page } = context, inbox = page.locator('#activity-inbox'), badge = page.locator('#inbox-count');
        await prepare(context);
        await context.open(`/dist/popup/popup.html?theme=${theme}`);
        await waitForText(page, '#inbox-count', '1');
        await waitForText(page, '#state', /\S/);
        // The popup applies the saved theme itself.
        await page.waitForFunction(value => document.documentElement.dataset.bpbTheme === value, theme);
        await setZoom(page, zoom);
        const { boxes: [action, entry] } = await readGeometry(page, ['#activity-inbox', '.inbox-entry']);
        assert.ok(action!.width < entry!.width / 2, 'Open inbox is a compact action, not a full-width button');
        assert.equal(await page.locator('.inbox-entry h2').textContent(), 'Activity inbox');
        assert.equal(await inbox.textContent(), 'Open inbox');
        assert.equal(await page.locator('.inbox-entry svg[aria-hidden="true"]').isVisible(), true);
        await inbox.focus();
        const still = await watchGeometry(page, ['#activity-inbox', '.inbox-entry', '#inbox-count', '.brand', '#state']);
        await inbox.hover();
        await still('hovering');

        // Reviewed activities stay in `pending`; only the queue drives the badge.
        for (const queued of [0, 99, 200, 1]) {
            await setState(page, { queued }, true);
            await page.waitForFunction(value => document.querySelector('#activity-inbox')!.getAttribute('aria-label')!.includes(`${value} waiting`), queued);
            await still(`${queued} waiting`);
            assert.equal(await badge.textContent(), queued > 99 ? '99+' : queued ? String(queued) : '');
            if (!queued) assert.equal(await badge.isHidden(), true, 'nothing waiting paints no badge');
        }
        for (const [state, text] of [
            [{ configured: false, manual: false, queued: 0 }, 'Connect Garmin'],
            [{ configured: true, manual: true, queued: 0 }, 'ready when you check'],
            [{ configured: true, manual: false, queued: 200 }, '200 waiting for peak checks'],
            [{ error: { code: 'key-rejected' } }, 'Garmin needs a new key'],
        ] as const) {
            await setState(page, state, true);
            await waitForText(page, '#activity-inbox-status', text);
            await still(text);
        }

        await inbox.press('Enter');
        await waitForBusy(page, '#activity-inbox');
        await still('a pending inbox');
        assert.equal(await isFocused(page, '#activity-inbox'), true);
        await inbox.press('Enter');
        await inbox.press('Space');
        await inbox.click({ force: true });
        assert.equal(await count(page, 'open'), 1, 'opening ignores repeated activation');
        await page.evaluate(() => (window as unknown as FixtureWindow).fixture.finishOpen({ ok: false }));
        await waitForText(page, '#activity-inbox-status', 'Couldn’t open inbox');
        await still('an inbox that could not open');
        assert.equal(await isFocused(page, '#activity-inbox'), true);
        await inbox.press('Space');
        await waitForBusy(page, '#activity-inbox');
        await still('a retried inbox');
        assert.equal(await count(page, 'open'), 2);
        await page.evaluate(() => (window as unknown as FixtureWindow).fixture.finishOpen({ ok: true }));
        await page.waitForFunction(() => (window as unknown as FixtureWindow).fixture.counts.close === 1);
        await still('an opened inbox');
        assert.equal(await count(page, 'capture'), 0, 'the inbox never starts a capture');
        assert.equal(await page.evaluate(() => document.documentElement.dataset.bpbTheme), theme);
        assert.equal(await pageFits(page), true);

        await setEnabled(page, false);
        await page.locator('.inbox-entry').waitFor({ state: 'hidden' });
        await page.locator('#open-settings').focus();
        await page.keyboard.press('Tab');
        assert.equal(await isFocused(page, '#activity-inbox'), false, 'a hidden inbox entry leaves the Tab order');
    },
});

const narrowInboxCase: DomCase = {
    name: 'the inbox fits a 390px window at 200%',
    viewport: { width: 390, height: 1000 },
    async run(context) {
        await prepare(context);
        await openPage(context, 'options/inbox.html', '');
        await context.page.locator('.garmin-activity').waitFor();
        await setZoom(context.page, 2);
        assert.equal(await pageFits(context.page), true);
    },
};

const SCENARIOS: [string, (context: DomContext, layout: Layout) => Promise<void>][] = [
    ['Garmin settings land under a late section and keep the reading position', navigationCase],
    ['connection, preferences, access and deletion settle in place', settingsCase],
    ['a first connection settles in place', setupCase],
    ['a waiting queue explains itself without moving the list', queuedCase],
    ['the inbox lists compact aligned rows and dismisses in place', listCase],
    ['checking, reviewing, dismissing and opening settle in place', reviewCase],
    ['a disabled inbox stays quiet and can be turned on', disabledCase],
];
const LAYOUTS: Layout[] = (['light', 'dark'] as const).flatMap(theme => [1180, 390].map(width => ({ theme, width })));

export default defineDomSuite({ name: 'Garmin UI', cases: [
    ...LAYOUTS.flatMap(layout => SCENARIOS.map(([name, run]): DomCase => ({
        name: `${name} at ${layout.width}px ${layout.theme}`,
        viewport: { width: layout.width, height: 1000 },
        async run(context) { await prepare(context); await run(context, layout); },
    }))),
    narrowInboxCase,
    ...(['light', 'dark'] as const).flatMap(theme => [1, 2].map(zoom => popupCase(theme, zoom))),
] });
