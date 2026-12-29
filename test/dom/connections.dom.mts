/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Disconnecting Garmin, ImgBB or GitHub in the built Settings page. Service,
// storage and permission replies are stubbed; native permission prompts and
// window focus are not exercised.

import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { defineDomSuite, type DomCase, type DomContext } from '../../scripts/dom-tier.mts';
import { settingsSchema } from '../../src/settings/settings-schema.ts';

interface Service { name: 'garmin' | 'imgbb' | 'github'; section: string; action: string; status: string; following: string }
const SERVICES: Service[] = [
    { name: 'garmin', section: '#capture-garmin', action: '#garmin-disconnect', status: '#garmin-key-status', following: '#capture-gpx' },
    { name: 'imgbb', section: '#capture-photos', action: '#imgbb-key-remove', status: '#imgbb-key-status', following: '#map-chart' },
    { name: 'github', section: '#github-connection', action: '#github-disconnect', status: '#github-disconnect-status', following: '#github-backup' },
];
const [GARMIN, IMGBB, GITHUB] = SERVICES as [Service, Service, Service];

interface Fixture {
    /** Disconnect requests received, and the one still waiting for an answer. */
    disconnects: number;
    answer: ((removed: boolean) => void) | null;
    permissionRequests: number;
    holdPermission: boolean;
    grantPermission: ((allow?: boolean) => void) | null;
    authReads: number;
    githubBegins: number;
    garminStatusFails: boolean;
    focused: Element | null;
    setConnected(service: Service['name'], value: boolean): void;
    notifyGithub(): void;
    setGarminEnabled(value: boolean): void;
}
type FixtureWindow = Window & { fixture: Fixture };

function installServices({ defaults, theme, enabled }: { defaults: Record<string, unknown>; theme: string; enabled: boolean }) {
    type Listener = (changes: Record<string, { newValue: unknown }>, area: string) => void;
    const settings: Record<string, unknown> = { ...defaults, theme, enableGarminInbox: enabled, enableReportEditor: enabled, enableGithubBackup: enabled };
    const connected = { garmin: true, imgbb: true, github: true };
    const owner = 'fixture-account-with-long-login-name', name = 'a-long-backup-repository-name-for-mountain-trip-reports';
    const listeners: Listener[] = [];
    const announce: Listener = (changes, area) => { for (const listener of listeners) listener(changes, area); };
    let githubGranted = enabled, imgbbGranted = enabled;
    const fixture: Fixture = {
        disconnects: 0, answer: null, permissionRequests: 0, holdPermission: false, grantPermission: null,
        authReads: 0, githubBegins: 0, garminStatusFails: false, focused: null,
        setConnected(service, value) { connected[service] = value; },
        notifyGithub() { announce({ bpbGithubAuth: { newValue: connected.github ? { account: { login: owner } } : null } }, 'local'); },
        setGarminEnabled(value) { settings.enableGarminInbox = value; announce({ bpbSettings: { newValue: settings } }, 'sync'); },
    };
    const disconnects: Record<string, Service['name']> = { GARMIN_DISCONNECT: 'garmin', PHOTO_IMGBB_REMOVE_KEY: 'imgbb', GITHUB_AUTH_DISCONNECT: 'github' };
    const answer = async (message: { type: string; list?: string; patch?: object }) => {
        const service = disconnects[message.type];
        if (service) {
            fixture.disconnects++;
            return new Promise(resolve => {
                fixture.answer = removed => {
                    fixture.answer = null;
                    if (removed) connected[service] = false;
                    if (removed && service === 'github') fixture.notifyGithub();
                    resolve(removed ? { ok: true, configured: false, connected: false, hasToken: false, accessRemoved: true }
                        : { ok: false, phase: 'error', error: { message: 'The saved connection could not be removed. Try Disconnect again.' } });
                };
            });
        }
        switch (message.type) {
        case 'SETTINGS_PATCH': Object.assign(settings, message.patch); return { ok: true, settings };
        case 'GARMIN_CONNECTION_STATUS': return { ok: true, configured: connected.garmin };
        case 'GARMIN_SUMMARY': return fixture.garminStatusFails ? { ok: false, error: { message: 'Local draft status could not be read.' } }
            : { ok: true, configured: connected.garmin, enabled: connected.garmin, connectedDate: '2026-10-31', pending: 25, items: [] };
        case 'PHOTO_IMGBB_STATUS': return { ok: true, configured: connected.imgbb, permissionGranted: imgbbGranted };
        case 'GITHUB_AUTH_STATUS':
            fixture.authReads++;
            return { connected: connected.github, hasToken: connected.github, repo: { owner, name, fullName: `${owner}/${name}` }, account: { login: owner } };
        case 'GITHUB_AUTH_BEGIN': fixture.githubBegins++; return { phase: 'polling', userCode: 'ABCD-EFGH', expiresIn: 900 };
        case 'GITHUB_AUTH_STATE': return { phase: 'polling' };
        case 'GITHUB_CLIMBER_LISTS': return message.list ? { ok: true, count: 0, state: { enabled: false, phase: 'local' } } : { ok: true, favorites: false, ignored: false };
        default: return { ok: true, count: 0 };
        }
    };
    const area = { get: async () => ({ bpbSettings: settings, bpbDeviceSettings: { schemaVersion: 1, settings } }), set: async () => {}, remove: async () => {} };
    const api = {
        storage: { sync: area, local: area, session: area, onChanged: { addListener: (listener: Listener) => listeners.push(listener), removeListener() {} } },
        permissions: {
            contains: async ({ origins }: { origins: string[] }) => {
                if (origins.includes('https://api.imgbb.com/*')) return imgbbGranted;
                return origins.some(origin => origin.includes('github.com')) ? githubGranted : enabled;
            },
            async request({ origins }: { origins: string[] }) {
                fixture.permissionRequests++;
                if (!fixture.holdPermission) return false;
                return new Promise(resolve => {
                    fixture.grantPermission = (allow = true) => {
                        fixture.grantPermission = null;
                        if (origins.includes('https://api.imgbb.com/*')) imgbbGranted = allow;
                        else githubGranted = allow;
                        resolve(allow);
                    };
                });
            },
            onAdded: { addListener() {} }, onRemoved: { addListener() {} },
        },
        runtime: { id: 'fixture', getManifest: () => ({ version: '4.0.2' }), getURL: (file: string) => new URL(`/dist/${file}`, location.origin).href, sendMessage: answer },
    };
    Object.assign(window, { fixture, chrome: api, browser: api });
}

type Theme = 'light' | 'dark';
interface Layout { theme: Theme; width: number; zoom: number }
const read = <Key extends keyof Fixture>(page: Page, key: Key) => page.evaluate(name => (window as unknown as FixtureWindow).fixture[name], key);
/** Waits until the page is waiting on a held reply. */
const waitForHeld = (page: Page, key: 'answer' | 'grantPermission') => page.waitForFunction(name => Boolean((window as unknown as FixtureWindow).fixture[name]), key);
const answerDisconnect = (page: Page, removed: boolean) => page.evaluate(ok => (window as unknown as FixtureWindow).fixture.answer!(ok), removed);
const isFocused = (page: Page, selector: string) => page.locator(selector).evaluate(element => element === document.activeElement);

const openSettings = async ({ page, open }: DomContext, { theme, zoom }: Layout, enabled: boolean, service: Service) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(installServices, { defaults: settingsSchema.DEFAULTS as unknown as Record<string, unknown>, theme, enabled });
    // The query makes a repeated visit to the same section a real navigation.
    await open(`/dist/options/options.html?enabled=${enabled}${service.section}`);
    await page.locator(service.action).waitFor({ state: 'visible' });
    await page.evaluate(scale => {
        document.documentElement.style.zoom = String(scale);
        document.querySelector<HTMLElement>('.content')!.style.scrollBehavior = 'auto';
    }, zoom);
};

const readGeometry = (page: Page, { action, section, following }: Pick<Service, 'action' | 'section' | 'following'>) => page.evaluate(target => {
    const box = (element: Element) => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; };
    const button = document.querySelector<HTMLElement>(target.action)!;
    return { scroll: document.querySelector('.content')!.scrollTop, action: button.hidden ? null : box(button), row: box(button.parentElement!),
        section: box(document.querySelector(target.section)!), heading: box(document.querySelector(`${target.section} h3`)!), following: box(document.querySelector(target.following)!) };
}, { action, section, following });
type Geometry = Awaited<ReturnType<typeof readGeometry>>;
const assertStill = (before: Geometry, after: Geometry, label: string, { backupReplaced = false } = {}) => {
    assert.equal(after.scroll, before.scroll, `${label} moved the reading position`);
    for (const part of ['action', 'row', 'section', 'heading', 'following'] as const) {
        const from = before[part], to = after[part];
        if (!from || !to) continue;
        for (const key of ['x', 'y', 'width', 'height'] as const) {
            // Ending the shared GitHub connection replaces the backup options
            // with setup guidance: that panel stays anchored but may shrink.
            if (backupReplaced && part === 'following' && key === 'height') continue;
            assert.ok(Math.abs(from[key] - to[key]) <= 1, `${label} moved ${part} ${key}: ${JSON.stringify({ before, after })}`);
        }
    }
};

const imgbbPermissionCase = async (context: DomContext, layout: Layout) => {
    const { page, engine } = context;
    await openSettings(context, layout, false, IMGBB);
    const grant = page.getByRole('button', { name: 'Grant permission', exact: true });
    const status = page.locator(IMGBB.status);
    await page.locator(IMGBB.action).scrollIntoViewIfNeeded();
    const capture = async (state: string) => {
        const directory = process.env.BPB_VERIFY_ARTIFACTS;
        if (directory) await page.screenshot({ path: `${directory}/imgbb-${engine}-${layout.width}-${layout.zoom}-${layout.theme}-${state}.png` });
    };
    await capture('idle');
    assert.ok(await grant.isVisible(), 'a saved key without upload access needs a way to grant permission without re-entering the key');
    await page.evaluate(() => { (window as unknown as FixtureWindow).fixture.holdPermission = true; });
    await grant.focus();
    const before = await readGeometry(page, IMGBB);
    const button = await grant.boundingBox();
    const check = async (state: string) => {
        assertStill(before, await readGeometry(page, IMGBB), state);
        if (state !== 'success') {
            assert.deepEqual(await grant.boundingBox(), button, state);
            assert.ok(await grant.evaluate(element => document.activeElement === element), state);
        }
        await capture(state);
    };
    for (const allow of [false, true]) {
        await grant.press('Enter');
        await waitForHeld(page, 'grantPermission');
        await grant.press('Space');
        await grant.evaluate(element => (element as HTMLElement).click());
        await page.locator(IMGBB.action).evaluate(element => (element as HTMLElement).click());
        assert.equal(await read(page, 'permissionRequests'), allow ? 2 : 1);
        assert.equal(await read(page, 'disconnects'), 0);
        assert.equal(await grant.getAttribute('aria-disabled'), 'true');
        await check(allow ? 'retry' : 'pending');
        await page.evaluate(value => (window as unknown as FixtureWindow).fixture.grantPermission!(value), allow);
        await status.filter({ hasText: allow ? /configured on this device/ : /still need access/ }).waitFor();
        await check(allow ? 'success' : 'declined');
    }
    assert.equal(await grant.isVisible(), false);
    assert.ok(await isFocused(page, IMGBB.status));
    assert.ok(await page.locator('.content').evaluate(element => element.scrollWidth <= element.clientWidth + 1));
};

/** Another tab reconnects Garmin: its action returns without taking focus. */
const reconnectGarmin = async (page: Page, enabled: boolean) => {
    const removed = await readGeometry(page, GARMIN);
    await page.evaluate(value => {
        const { fixture } = window as unknown as FixtureWindow;
        fixture.focused = document.activeElement;
        fixture.setConnected('garmin', true);
        fixture.setGarminEnabled(value);
    }, enabled);
    await page.locator(GARMIN.action).waitFor({ state: 'visible' });
    await page.locator(GARMIN.status).filter({ hasText: /^Connected on this device$/ }).waitFor();
    assertStill(removed, await readGeometry(page, GARMIN), 'an outside reconnection');
    assert.equal(await page.evaluate(() => document.activeElement === (window as unknown as FixtureWindow).fixture.focused), true, 'an outside reconnection keeps focus');
};

const reconnectGithub = async (page: Page) => {
    const reads = await page.evaluate(() => {
        const { fixture } = window as unknown as FixtureWindow;
        fixture.focused = document.activeElement;
        const count = fixture.authReads;
        fixture.notifyGithub();
        return count;
    });
    await page.waitForFunction(previous => (window as unknown as FixtureWindow).fixture.authReads > previous, reads);
    assert.equal(await page.evaluate(() => document.activeElement === (window as unknown as FixtureWindow).fixture.focused), true, 'a credential notice keeps focus');
    const removed = await readGeometry(page, GITHUB);
    await page.evaluate(() => {
        const { fixture } = window as unknown as FixtureWindow;
        fixture.setConnected('github', true);
        fixture.notifyGithub();
    });
    await page.locator(GITHUB.action).waitFor({ state: 'visible' });
    assert.doesNotMatch(await page.locator(GITHUB.status).textContent() ?? '', /^Disconnected/);
    assertStill(removed, await readGeometry(page, GITHUB), 'an outside reconnection', { backupReplaced: true });
    assert.equal(await isFocused(page, GITHUB.action), true, 'an outside reconnection returns focus to Disconnect');
};

const disconnectCase = (service: Service, enabled: boolean) => async (context: DomContext, layout: Layout) => {
    const { page } = context, action = page.locator(service.action);
    await openSettings(context, layout, enabled, service);
    await action.scrollIntoViewIfNeeded();
    await action.focus();
    const before = await readGeometry(page, service);
    await action.press('Enter');
    await waitForHeld(page, 'answer');
    assert.equal(await action.getAttribute('aria-busy'), 'true');
    await action.press('Space');
    await action.evaluate(button => (button as HTMLElement).click());
    assert.equal(await read(page, 'disconnects'), 1, 'a pending removal ignores repeated activation');
    assert.equal(await isFocused(page, service.action), true);
    assertStill(before, await readGeometry(page, service), 'a pending removal');

    await answerDisconnect(page, false);
    await page.locator(service.status).filter({ hasText: /could not be removed/ }).waitFor();
    await page.waitForFunction(selector => document.querySelector(selector)!.getAttribute('aria-busy') !== 'true', service.action);
    assertStill(before, await readGeometry(page, service), 'an error');
    assert.equal(await isFocused(page, service.action), true);

    await action.press('Enter');
    await waitForHeld(page, 'answer');
    assert.equal(await read(page, 'disconnects'), 2);
    assertStill(before, await readGeometry(page, service), 'a retry');
    await answerDisconnect(page, true);
    await action.waitFor({ state: 'hidden' });
    assert.equal(await action.evaluate(button => getComputedStyle(button).display), 'none');
    assertStill(before, await readGeometry(page, service), 'success', { backupReplaced: service === GITHUB });
    assert.equal(await read(page, 'permissionRequests'), 0, 'disconnecting never asks for a permission');
    assert.equal(await page.locator('.content').evaluate(content => content.scrollWidth <= content.clientWidth + 1), true, 'no horizontal overflow');
    assert.equal(await page.evaluate(() => {
        const active = document.activeElement;
        return active instanceof HTMLElement && active !== document.body && !active.hidden;
    }), true, 'focus moves to a visible control');
    if (service === GARMIN) await reconnectGarmin(page, enabled);
    if (service === GITHUB) await reconnectGithub(page);
};

// Connected is not enough to delete local drafts: their count must be known, so
// the action follows the real change from unreadable to readable and back.
const unknownDraftsCase = async (context: DomContext, layout: Layout) => {
    const { page } = context, remove = page.locator('#garmin-delete'), confirmation = page.locator('#garmin-delete-confirmation');
    const surface = { ...GARMIN, action: '#garmin-delete' };
    const setStatusFails = (fails: boolean) => page.evaluate(value => {
        const { fixture } = window as unknown as FixtureWindow;
        fixture.garminStatusFails = value;
        fixture.setGarminEnabled(true);
    }, fails);
    const waitForDisabled = (value: 'true' | 'false') => page.waitForFunction(expected =>
        document.getElementById('garmin-delete')!.getAttribute('aria-disabled') === expected, value);
    await openSettings(context, layout, false, GARMIN);
    await setStatusFails(true);
    await page.locator('#garmin-settings-status').filter({ hasText: /Deleting local data is unavailable/ }).waitFor();
    await page.locator('#garmin-preferences summary').click();
    await remove.scrollIntoViewIfNeeded();
    await remove.focus();
    assert.equal(await remove.getAttribute('aria-disabled'), 'true');
    const before = await readGeometry(page, surface);
    await remove.press('Enter');
    await remove.press('Space');
    assert.equal(await confirmation.isVisible(), false);

    await setStatusFails(false);
    await waitForDisabled('false');
    assertStill(before, await readGeometry(page, surface), 'a recovered draft count');
    assert.equal(await isFocused(page, '#garmin-delete'), true);
    await remove.press('Enter');
    assert.equal(await page.locator('#garmin-delete-confirmation-title').textContent(), 'Delete 25 local Garmin drafts and their import history?');
    await confirmation.waitFor({ state: 'visible' });
    await page.locator('#garmin-delete-cancel').press('Enter');
    await confirmation.waitFor({ state: 'hidden' });
    assert.equal(await isFocused(page, '#garmin-delete'), true, 'Cancel returns to the delete action');

    // Opening the question may scroll it into view, so measure again from here.
    const canceled = await readGeometry(page, surface);
    await setStatusFails(true);
    await waitForDisabled('true');
    assertStill(canceled, await readGeometry(page, surface), 'a failed draft count');
    await remove.press('Enter');
    assert.equal(await confirmation.isVisible(), false);
    assert.equal(await read(page, 'disconnects'), 0, 'local data is kept');
};

/** Leaves GitHub setup waiting on the browser's permission prompt. */
const holdGithubSetup = async (context: DomContext, layout: Layout) => {
    const { page } = context;
    await openSettings(context, layout, false, GITHUB);
    await page.evaluate(() => { (window as unknown as FixtureWindow).fixture.holdPermission = true; });
    await page.locator('#github-panel button').filter({ hasText: 'Try again' }).click();
    await waitForHeld(page, 'grantPermission');
    return page.locator('#github-panel button').filter({ hasText: 'Connect GitHub' });
};
const assertSetupStayedClosed = async (page: Page) => {
    assert.equal(await read(page, 'githubBegins'), 0, 'an old permission request must not restart sign-in');
    assert.equal(await page.locator('.github-code').count(), 0);
};

const supersededSetupCase = async (context: DomContext, layout: Layout) => {
    const { page } = context, connect = await holdGithubSetup(context, layout);
    await page.locator(GITHUB.action).click();
    await waitForHeld(page, 'answer');
    await answerDisconnect(page, true);
    await page.locator(GITHUB.action).waitFor({ state: 'hidden' });
    const disconnected = await readGeometry(page, GITHUB);
    const reads = await page.evaluate(() => {
        const { fixture } = window as unknown as FixtureWindow, count = fixture.authReads;
        fixture.grantPermission!();
        return count;
    });
    await page.waitForFunction(previous => (window as unknown as FixtureWindow).fixture.authReads > previous, reads);
    await assertSetupStayedClosed(page);
    assertStill(disconnected, await readGeometry(page, GITHUB), 'a late permission');
    await connect.click();
    await page.locator('.github-code').waitFor({ state: 'visible' });
    assert.equal(await read(page, 'githubBegins'), 1, 'a new Connect still works');
};

const removedElsewhereCase = async (context: DomContext, layout: Layout) => {
    const { page } = context, connect = await holdGithubSetup(context, layout);
    await page.evaluate(() => {
        const { fixture } = window as unknown as FixtureWindow;
        fixture.setConnected('github', false);
        fixture.notifyGithub();
        fixture.grantPermission!();
    });
    await connect.waitFor({ state: 'visible' });
    await assertSetupStayedClosed(page);
};

const SCENARIOS: [string, (context: DomContext, layout: Layout) => Promise<void>][] = [
    ['ImgBB permission can be granted without re-entering the key', imgbbPermissionCase],
    ...SERVICES.flatMap(service => [true, false].map((enabled): typeof SCENARIOS[number] =>
        [`${service.name} disconnects, fails and recovers in place with its feature ${enabled ? 'on' : 'off'}`, disconnectCase(service, enabled)])),
    ['Garmin drafts cannot be deleted while their count is unknown', unknownDraftsCase],
    ['disconnecting GitHub cancels a setup waiting for permission', supersededSetupCase],
    ['removing GitHub elsewhere cancels a setup waiting for permission', removedElsewhereCase],
];
const LAYOUTS: Layout[] = (['light', 'dark'] as const).flatMap(theme =>
    ([[1180, 1], [390, 1], [1180, 2]] as const).map(([width, zoom]) => ({ theme, width, zoom })));

export default defineDomSuite({ name: 'service connections', cases: LAYOUTS.flatMap(layout => SCENARIOS.map(([name, run]): DomCase => ({
    name: `${name} at ${layout.width}px ${layout.theme} ${layout.zoom}x`,
    viewport: { width: layout.width, height: 1000 },
    run: context => run(context, layout),
}))) });
