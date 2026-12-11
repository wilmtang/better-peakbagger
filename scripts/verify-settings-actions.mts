// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/* eslint-disable @typescript-eslint/no-shadow -- page-world callbacks take the outer value as their argument. */
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { settingsTransfer } from '../src/settings/settings-transfer.ts';

// The stubbed extension API and the probes this check plants in the page.
interface ActionProbes {
    __calls: number;
    __openedTabs: string[];
    __hold: string | null;
    __finish: ((response: unknown) => void) | null;
    __heldMessage: StubMessage;
    chrome: unknown;
}
interface StubMessage { type: string; action?: string; list?: 'favorites' | 'ignored'; [field: string]: unknown }
type Box = { x: number; y: number; width: number; height: number };
type Region = Record<string, Box>;
interface LayoutVariant { theme: string; width: number; name: string }

// Real shipped Settings with held worker replies; no credentials or remote writes.
export async function verifySettingsActions(page: Page, origin: string, variant: LayoutVariant,
    { capture }: { capture: (page: Page, name: string) => Promise<unknown> }) {
    await page.addInitScript(({ theme }) => {
        const settings = { theme, enableGithubBackup: true, enableReportEditor: true };
        const area = { get: async () => ({ bpbSettings: settings, bpbDeviceSettings: { schemaVersion: 1, settings } }), set: async () => {}, remove: async () => {} };
        const query = new URL(location.href).searchParams;
        const enabled = { favorites: query.has('mixed'), ignored: false };
        const reviews: Partial<Record<'favorites' | 'ignored', unknown>> = {};
        const repo = { owner: 'fixture', name: 'backup', fullName: 'fixture/backup' };
        (globalThis as unknown as ActionProbes).__calls = 0;
        (globalThis as unknown as ActionProbes).__openedTabs = [];
        (globalThis as unknown as ActionProbes).chrome = {
            tabs: { create: async (details: { url: string }) => { (globalThis as unknown as ActionProbes).__openedTabs.push(details.url); } },
            storage: { sync: area, local: area, session: area, onChanged: { addListener() {}, removeListener() {} } },
            permissions: { contains: async () => true, request: async () => true, onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
            runtime: { id: 'fixture', getManifest: () => ({ version: '4.0.2' }),
                getURL: (file: string) => new URL(`/dist/${file}`, location.origin).href,
                sendMessage: async (message: StubMessage) => {
                    const key = [message.type, message.list, message.action].filter(Boolean).join(':');
                    if (key === (globalThis as unknown as ActionProbes).__hold) {
                        (globalThis as unknown as ActionProbes).__heldMessage = message;
                        (globalThis as unknown as ActionProbes).__calls++;
                        return new Promise(resolve => {
                            (globalThis as unknown as ActionProbes).__finish = response => {
                                (globalThis as unknown as ActionProbes).__finish = null;
                                if (message.list) {
                                    const result = response as { ok?: boolean; preview?: unknown };
                                    if (result.preview) reviews[message.list] = result.preview;
                                    else if (result.ok) delete reviews[message.list];
                                } else if (message.type === 'GITHUB_CLIMBER_LISTS' && (response as { ok?: boolean }).ok) {
                                    enabled.favorites = enabled.ignored = message.action === 'enable';
                                }
                                resolve(response);
                            };
                        });
                    }
                    if (message.type === 'GITHUB_AUTH_STATUS') return { connected: !query.has('offline'), hasToken: true, repo, account: { login: 'fixture' } };
                    if (message.type === 'GITHUB_CLIMBER_LISTS') {
                        if (message.list) {
                            const preview = reviews[message.list] ?? null;
                            return { ok: true, state: { enabled: enabled[message.list], phase: preview ? 'review' : 'local' }, count: 0, preview };
                        }
                        if (message.action === 'enable' || message.action === 'disable') {
                            enabled.favorites = enabled.ignored = message.action === 'enable';
                        }
                        return { ok: true, ...enabled };
                    }
                    if (message.type === 'GITHUB_PHOTOS_STATUS') return { ok: true, connected: true, repo, state: null };
                    if (message.type === 'PHOTO_IMGBB_STATUS') return { ok: true, configured: true, permissionGranted: true };
                    if (message.type === 'SETTINGS_PATCH') { Object.assign(settings, message.patch); return { ok: true, settings }; }
                    return { ok: true, count: 0 };
                } },
        };
    }, variant);
    await page.goto(`${origin}/dist/options/options.html#github`);
    await page.locator('#photos-github-status').filter({ hasText: /No photo-library backup|Ready to back up/ }).waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const backupPairs = ['settings-backup-github', 'favorites', 'ignored', 'photos'];
    for (const prefix of backupPairs) {
        assert.equal(await page.locator(`#${prefix}-backup`).textContent(), 'Back up now', `${prefix}: consistent upload label`);
        assert.equal(await page.locator(`#${prefix}-restore`).textContent(), 'Restore…', `${prefix}: consistent preview label`);
    }
    assert.equal(await page.locator('.backup-confirmation[hidden]').evaluateAll(panels =>
        panels.every(panel => getComputedStyle(panel).display === 'none')), true, 'closed confirmations are unpainted');
    const region = (selector: string) => page.locator(selector).evaluate((button: HTMLElement) => {
        const row = button.closest('.row')!;
        const rect = (element: Element | null | undefined) => {
            const { x, y, width, height } = element!.getBoundingClientRect();
            return { x, y, width, height };
        };
        return { row: rect(row), title: rect(row.querySelector('.title')),
            automatic: rect(row.parentElement?.querySelector('.backup-automatic') || document.getElementById('climber-lists-sync')),
            heading: rect(row.closest('.subsection')?.querySelector('h3')) };
    });
    const stableRegion = (before: Region, after: Region, label: string) => {
        for (const part of Object.keys(before)) for (const key of ['x', 'y', 'width', 'height'] as const) {
            assert.ok(Math.abs(before[part][key] - after[part][key]) <= 1,
                `${label}: ${part} ${key} shifted; ${JSON.stringify({ before, after })}`);
        }
    };
    for (const section of ['github-settings-backup', 'github-favorites-backup', 'github-photos-backup']) {
        await page.locator(`#${section}`).scrollIntoViewIfNeeded();
        await capture(page, `${variant.name}-${section}-idle`);
    }
    const cases = [
        ['#settings-backup-github-backup', 'GITHUB_SETTINGS_BACKUP'],
        ['#settings-backup-github-restore', 'GITHUB_SETTINGS_RESTORE'],
        ['#favorites-backup', 'GITHUB_CLIMBER_LISTS:favorites:backup'],
        ['#favorites-restore', 'GITHUB_CLIMBER_LISTS:favorites:restore'],
        ['#photos-backup', 'GITHUB_PHOTOS_BACKUP'],
        ['#photos-restore', 'GITHUB_PHOTOS_RESTORE_PREVIEW'],
        ['#ignored-backup', 'GITHUB_CLIMBER_LISTS:ignored:backup'],
        ['#ignored-restore', 'GITHUB_CLIMBER_LISTS:ignored:restore'],
        ['#imgbb-key-save', 'PHOTO_IMGBB_SAVE_KEY'],
        ['.github-history button', 'PEAKBAGGER_MY_ASCENTS'],
    ];
    const failures = [];
    const focus = async (selector: string, label: string) => {
        await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))));
        const active = await page.locator(selector).first().evaluate(element => document.activeElement === element);
        if (!active) failures.push(label);
    };
    for (const textScale of [1, 2]) {
        // Enlarged control text is additional coverage, not native browser zoom.
        await page.addStyleTag({ content: `button, input, select { font-size: ${14 * textScale}px !important; }` });
        const transfer = await page.locator('#settings-backup-export').evaluate((button: HTMLElement) => {
            const row = button.closest('.row')!;
            return { row: row.getBoundingClientRect().width, label: row.querySelector('.label')!.getBoundingClientRect().width };
        });
        if (transfer.row > 560) assert.ok(transfer.label >= transfer.row / 3,
            `file transfer actions must leave readable space for their description: ${JSON.stringify(transfer)}`);
        const buttonShapes = [];
        for (const prefix of backupPairs) {
            const action = page.locator(`#${prefix}-backup`);
            await action.scrollIntoViewIfNeeded();
            buttonShapes.push(await action.evaluate((button: HTMLElement) => {
                const { width, height } = button.getBoundingClientRect();
                const actions = button.closest('.backup-actions')!;
                const controls = button.closest('.backup-controls');
                const css = getComputedStyle(button);
                const card = button.closest('.card')!.getBoundingClientRect();
                const group = actions.getBoundingClientRect();
                const row = button.closest('.row')!.getBoundingClientRect();
                if (card.width <= 560
                    && Math.abs(group.x - row.x - parseFloat(getComputedStyle(button.closest('.row')!).paddingLeft)) > 1) {
                    throw new Error('Narrow backup actions must align with the row text');
                }
                if (!controls) throw new Error('Every backup uses the common controls owner');
                return { width, height, fontSize: css.fontSize, padding: css.padding, borderRadius: css.borderRadius };
            }));
        }
        for (const { width, height, ...style } of buttonShapes) {
            const { width: expectedWidth, height: expectedHeight, ...expectedStyle } = buttonShapes[0];
            assert.ok(Math.abs(width - expectedWidth) <= 1 && Math.abs(height - expectedHeight) <= 1,
                'backup buttons share their size within 1px browser rounding');
            assert.deepEqual(style, expectedStyle, 'backup buttons share their style');
        }
        const toggle = page.locator('#climber-lists-sync-enable');
        await toggle.scrollIntoViewIfNeeded();
        await toggle.focus();
        const beforeToggle = await toggle.boundingBox();
        const beforeRows = await Promise.all(['favorites', 'ignored'].map(list => region(`#${list}-backup`)));
        const toggleScroll = await page.locator('.content').evaluate(pane => pane.scrollTop);
        for (const enabled of [true, false]) {
            await toggle.press('Space');
            for (const [index, list] of ['favorites', 'ignored'].entries()) {
                await page.locator(`#${list}-backup`).filter({ hasText: enabled ? 'Sync now' : 'Back up now' }).waitFor();
                stableRegion(beforeRows[index], await region(`#${list}-backup`), `${list}: toggling shared sync`);
            }
            stableRegion({ toggle: beforeToggle! }, { toggle: (await toggle.boundingBox())! }, 'shared sync control');
            assert.equal(await page.locator('.content').evaluate(pane => pane.scrollTop), toggleScroll);
            assert.equal(await toggle.isChecked(), enabled);
            assert.equal(await toggle.evaluate(element => element === document.activeElement), true);
        }
        for (const [selector, type] of cases) {
            await page.locator('#imgbb-key').fill('0123456789abcdef0123456789abcdef');
            const action = page.locator(selector);
            await action.scrollIntoViewIfNeeded();
            await page.evaluate(type => { (globalThis as unknown as ActionProbes).__hold = type; (globalThis as unknown as ActionProbes).__calls = 0; (globalThis as unknown as ActionProbes).__finish = null; }, type);
            await action.focus();
            const before = await action.boundingBox();
            const beforeRegion = backupPairs.some(prefix => selector === `#${prefix}-backup` || selector === `#${prefix}-restore`)
                ? await region(selector) : null;
            const scroll = await page.locator('.content').evaluate(element => element.scrollTop);
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
            await focus(selector, `${selector} pending at ${textScale}x`);
            await page.keyboard.press('Enter');
            await page.keyboard.press('Space');
            assert.equal(await page.evaluate(() => (globalThis as unknown as ActionProbes).__calls), 1, `${selector}: no duplicate work`);
            const pending = await action.boundingBox();
            for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(before![key] - pending![key]) <= 1, `${selector}: pending ${key}`);
            if (beforeRegion) stableRegion(beforeRegion, await region(selector), `${selector} pending`);
            await page.evaluate(type => (globalThis as unknown as ActionProbes).__finish!({ ok: false, error: type === 'PEAKBAGGER_MY_ASCENTS'
                ? { code: 'peakbagger-unverified', message: 'Your Peakbagger account could not be verified. Open Peakbagger, check your session, then try again.' }
                : { code: 'network', message: 'Connection unavailable. Try again.' } }), type);
            await page.waitForFunction(selector => !document.querySelector<HTMLButtonElement>(selector)!.disabled
                && document.querySelector(selector)!.getAttribute('aria-disabled') !== 'true', selector);
            await focus(selector, `${selector} failed at ${textScale}x`);
            if (beforeRegion) stableRegion(beforeRegion, await region(selector), `${selector} error`);
            if (type === 'PEAKBAGGER_MY_ASCENTS') {
                await capture(page, `${variant.name}-settings-my-ascents-${textScale}`);
                const recovery = page.locator('.github-history-status button');
                assert.equal(await recovery.textContent(), 'Open Peakbagger');
                await recovery.press('Enter');
                assert.equal(await page.evaluate(() => (globalThis as unknown as ActionProbes).__openedTabs.at(-1)), 'https://www.peakbagger.com/Default.aspx');
            }
            if (Math.abs(scroll - await page.locator('.content').evaluate(element => element.scrollTop)) > 1) failures.push(`${selector}: error reading position`);
            await page.locator('#status-error-dismiss').evaluate((button: HTMLElement) => { if (!button.closest('[hidden]')) button.click(); });
            // Retry while deliberately moving to another visible control. A
            // late completion may update status, but may not reclaim focus.
            await action.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
            const outside = page.locator('.nav-item').first();
            await outside.focus();
            await page.evaluate(() => (globalThis as unknown as ActionProbes).__finish!({ ok: true, result: { repo: 'fixture/backup', signature: 'fixture' }, state: { enabled: false, phase: 'backed-up' } }));
            await page.waitForFunction(selector => !document.querySelector<HTMLButtonElement>(selector)!.disabled
                && document.querySelector(selector)!.getAttribute('aria-disabled') !== 'true', selector);
            await focus('.nav-item', `${selector} completion respects moved focus at ${textScale}x`);
            await action.scrollIntoViewIfNeeded();
            if (selector === '#ignored-backup' || selector === '#imgbb-key-save') await capture(page, `${variant.name}-settings-${selector.slice(1)}-${textScale}`);
        }
    }
    // First-device replacement is a deliberate disclosure. Once open, its
    // pending/error/retry states must retain geometry, focus and reading position.
    {
        const selector = '#settings-backup-github-backup', type = 'GITHUB_SETTINGS_BACKUP', path = 'settings.json';
        const action = page.locator(selector);
        await action.scrollIntoViewIfNeeded();
        await page.evaluate(type => { (globalThis as unknown as ActionProbes).__hold = type; (globalThis as unknown as ActionProbes).__finish = null; }, type);
        await action.press('Enter');
        await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
        await page.evaluate(path => (globalThis as unknown as ActionProbes).__finish!({ ok: false, error: { code: 'backup-review' },
            review: { path, scope: 'fixture', localSignature: 'local', remoteSignature: 'remote' } }), path);
        const panel = action.locator('xpath=ancestor::*[contains(@class,"subsection")][1]').locator('.backup-replacement');
        await panel.waitFor({ state: 'visible' });
        assert.equal(await panel.getByRole('button', { name: 'Cancel backup replacement', exact: true }).evaluate(element => document.activeElement === element), true, 'replacement enters its Cancel action');
        const accept = panel.getByRole('button', { name: 'Replace GitHub backup with this device’s copy', exact: true });
        await accept.scrollIntoViewIfNeeded();
        const before = await accept.boundingBox();
        const scroll = await page.locator('.content').evaluate(element => element.scrollTop);
        await accept.press('Enter');
        await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
        await accept.press('Space');
        const during = await accept.boundingBox();
        for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(before![key] - during![key]) <= 1, `replacement ${key}`);
        assert.equal(await accept.evaluate(element => document.activeElement === element), true);
        await page.evaluate(() => (globalThis as unknown as ActionProbes).__finish!({ ok: false, error: { code: 'network' } }));
        await page.waitForFunction(() => !document.querySelector('.backup-replacement:not([hidden])')?.hasAttribute('aria-busy'));
        assert.equal(await page.locator('.content').evaluate(element => element.scrollTop), scroll);
        await capture(page, `${variant.name}-${path}-replacement-retry`);
        await accept.press('Enter');
        await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
        await page.evaluate(() => (globalThis as unknown as ActionProbes).__finish!({ ok: true, result: { repo: 'fixture/backup', signature: 'fixture' } }));
        await panel.waitFor({ state: 'hidden' });
    }
    // Removing a key intentionally removes its own action; continue at Save.
    await page.evaluate(() => { (globalThis as unknown as ActionProbes).__hold = 'PHOTO_IMGBB_REMOVE_KEY'; (globalThis as unknown as ActionProbes).__finish = null; });
    await page.locator('#imgbb-key-remove').press('Enter');
    await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
    await focus('#imgbb-key-remove', 'remove key pending focus');
    await page.evaluate(() => (globalThis as unknown as ActionProbes).__finish!({ ok: true }));
    await page.locator('#imgbb-key-remove').waitFor({ state: 'hidden' });
    await focus('#imgbb-key-save', 'remove key continues at Save');
    const settings = { theme: variant.theme, enableGithubBackup: true, enableReportEditor: true };
    const same = { added: 0, removed: 0 };
    const unchanged = { local: same, remote: same };
    const restores = [
        { trigger: '#settings-backup-github-restore', read: 'GITHUB_SETTINGS_RESTORE',
            reply: { ok: true, content: settingsTransfer.serialize(settingsTransfer.buildPayload(settings,
                { extensionVersion: '4.0.2', exportedAt: '2026-10-22T12:00:00Z' } as never)) },
            panel: '#settings-backup-confirmation', confirm: '#settings-backup-confirm', write: 'SETTINGS_PATCH',
            result: { ok: true, settings } },
        { trigger: '#photos-restore', read: 'GITHUB_PHOTOS_RESTORE_PREVIEW',
            reply: { ok: true, signature: 'fixture', remotePhotos: 1, remoteTombstones: 0, counts: { update: 1 }, conflicts: [] },
            panel: '#photos-restore-confirmation', confirm: '#photos-restore-confirm', write: 'GITHUB_PHOTOS_RESTORE', result: { ok: true } },
        ...['favorites', 'ignored'].map(list => ({
            trigger: `#${list}-restore`, read: `GITHUB_CLIMBER_LISTS:${list}:restore`,
            reply: { ok: true, preview: { id: 'fixture', kind: 'restore', local: [], remote: [], base: [], conflicts: [],
                impacts: { device: unchanged, github: unchanged, merge: unchanged } } },
            panel: `#${list}-review`, confirm: `#${list}-review-confirm`, write: `GITHUB_CLIMBER_LISTS:${list}:confirm`,
            result: { ok: true, state: { enabled: false, phase: 'restored' } },
        })),
    ];
    for (const item of restores) {
        await page.evaluate(type => { (globalThis as unknown as ActionProbes).__hold = type; (globalThis as unknown as ActionProbes).__finish = null; }, item.read);
        await page.locator(item.trigger).press('Enter');
        await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
        await page.evaluate(reply => (globalThis as unknown as ActionProbes).__finish!(reply), item.reply);
        await page.locator(item.panel).waitFor();
        assert.equal(await page.locator(item.confirm).evaluate((button: HTMLElement) => button.classList.contains('danger')), true,
            'every restore confirmation uses the shared destructive action style');
        if (item.panel.endsWith('-review')) assert.equal(await page.locator(`${item.panel}-mode`).locator('..').isVisible(), false,
            'restore must not leave an orphan list-choice prompt');
        await page.locator(item.panel).scrollIntoViewIfNeeded();
        await capture(page, `${variant.name}-${item.panel.slice(1)}-preview`);
        for (const success of [false, true]) {
            await page.evaluate(type => { (globalThis as unknown as ActionProbes).__hold = type; (globalThis as unknown as ActionProbes).__calls = 0; (globalThis as unknown as ActionProbes).__finish = null; }, item.write);
            await page.locator(item.confirm).press('Enter');
            await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
            await focus(item.confirm, `${item.confirm}: pending confirmation focus`);
            await page.keyboard.press('Enter');
            await page.keyboard.press('Space');
            assert.equal(await page.evaluate(() => (globalThis as unknown as ActionProbes).__calls), 1, `${item.confirm}: one confirmed write`);
            if (success) await page.locator('.nav-item').first().focus();
            await page.evaluate(reply => (globalThis as unknown as ActionProbes).__finish!(reply), success ? item.result : { ok: false, error: { code: 'network' } });
            if (success) {
                await page.locator(item.panel).waitFor({ state: 'hidden' });
                await focus('.nav-item', `${item.confirm}: completion respects moved focus`);
            } else {
                await page.waitForFunction(selector => document.querySelector(selector)!.getAttribute('aria-busy') !== 'true', item.panel);
                await focus(item.confirm, `${item.confirm}: error retains retry focus`);
            }
        }
    }
    // A migrated device may have enabled only one list. The mixed state must
    // describe that list and one keyboard activation must opt in to both.
    await page.goto(`${origin}/dist/options/options.html?mixed=1#climber-lists-sync`);
    const toggle = page.locator('#climber-lists-sync-enable');
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('#climber-lists-sync-enable')?.indeterminate);
    await page.locator('#climber-lists-sync-status').filter({ hasText: /only favorites sync/i }).waitFor();
    await page.locator('#favorites-backup').filter({ hasText: 'Sync now' }).waitFor();
    await page.locator('#ignored-backup').filter({ hasText: 'Back up now' }).waitFor();
    await toggle.scrollIntoViewIfNeeded();
    await toggle.focus();
    await capture(page, `${variant.name}-climber-lists-mixed`);
    const sharedRegion = () => toggle.evaluate(element => {
        const targets = { toggle: element, card: document.getElementById('climber-lists-sync')!,
            heading: document.getElementById('github-favorites-backup-heading')!, following: document.querySelector('.climber-sync-privacy')! };
        return Object.fromEntries(Object.entries(targets).map(([key, target]) => {
            const { x, y, width, height } = target.getBoundingClientRect();
            return [key, { x, y, width, height }];
        }));
    });
    const mixedRegion = await sharedRegion();
    const mixedScroll = await page.locator('.content').evaluate(pane => pane.scrollTop);
    for (const success of [false, true]) {
        await page.evaluate(() => {
            const probe = globalThis as unknown as ActionProbes;
            probe.__hold = 'GITHUB_CLIMBER_LISTS:enable'; probe.__calls = 0;
        });
        await toggle.press('Space');
        await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
        assert.equal(await toggle.getAttribute('aria-disabled'), 'true');
        await page.keyboard.press('Space');
        assert.equal(await page.evaluate(() => (globalThis as unknown as ActionProbes).__calls), 1, 'shared setting was changed twice');
        stableRegion(mixedRegion, await sharedRegion(), 'shared setting pending');
        await page.evaluate(success => (globalThis as unknown as ActionProbes).__finish!(success
            ? { ok: true, favorites: true, ignored: true }
            : { ok: false, error: { message: 'Climber lists are unavailable. Try again.' } }), success);
        if (!success) {
            await page.locator('#climber-lists-sync-status').filter({ hasText: 'Climber lists are unavailable.' }).waitFor();
            assert.equal(await toggle.evaluate((input: HTMLInputElement) => input.indeterminate), true);
            stableRegion(mixedRegion, await sharedRegion(), 'shared setting error');
            assert.equal(await toggle.evaluate(input => input === document.activeElement), true);
        }
        assert.equal(await page.locator('.content').evaluate(pane => pane.scrollTop), mixedScroll);
    }
    await page.locator('#ignored-backup').filter({ hasText: 'Sync now' }).waitFor();
    assert.equal(await toggle.evaluate((input: HTMLInputElement) => input.checked && !input.indeterminate), true);

    const removedFavorite = { cid: 900021, name: 'Example Climber', source: 'manual', addedAt: 1 };
    const renamedFavorite = { ...removedFavorite, name: 'Updated favorite name from the other device' };
    const keepRemoval = { local: same, remote: { added: 0, removed: 1 } };
    const preview = { id: 'favorite-conflict', kind: 'conflict', base: [removedFavorite], local: [], remote: [renamedFavorite],
        impacts: { device: keepRemoval, github: { local: { added: 1, removed: 0 }, remote: same }, merge: keepRemoval },
        conflicts: [{ cid: removedFavorite.cid, base: removedFavorite, device: null, github: renamedFavorite }] };
    const favoriteAction = page.locator('#favorites-backup');
    await page.evaluate(() => { (globalThis as unknown as ActionProbes).__hold = 'GITHUB_CLIMBER_LISTS:favorites:sync'; });
    await favoriteAction.press('Enter');
    await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
    await page.evaluate(preview => (globalThis as unknown as ActionProbes).__finish!({ ok: true, needsReview: true, preview }), preview);
    const reviewPanel = page.locator('#favorites-review');
    await reviewPanel.waitFor();
    assert.equal(await page.locator('#ignored-review').isVisible(), false);
    await reviewPanel.getByText('Device: Removed').waitFor();
    await reviewPanel.getByText(new RegExp(renamedFavorite.name)).first().waitFor();
    const choice = page.locator('#favorites-review-conflicts select');
    await choice.selectOption('device');
    await capture(page, `${variant.name}-favorites-remove-versus-edit`);
    const confirm = page.locator('#favorites-review-confirm');
    await confirm.scrollIntoViewIfNeeded();
    const beforeConfirm = await confirm.boundingBox();
    await page.evaluate(() => { (globalThis as unknown as ActionProbes).__hold = 'GITHUB_CLIMBER_LISTS:favorites:confirm'; });
    await confirm.press('Enter');
    await page.waitForFunction(() => typeof (globalThis as unknown as ActionProbes).__finish === 'function');
    const message = await page.evaluate(() => (globalThis as unknown as ActionProbes).__heldMessage);
    assert.deepEqual(message.choices, { [removedFavorite.cid]: 'device' });
    assert.equal(message.reviewId, preview.id);
    stableRegion({ confirm: beforeConfirm! }, { confirm: (await confirm.boundingBox())! }, 'favorite conflict confirmation');
    await page.evaluate(() => (globalThis as unknown as ActionProbes).__finish!({ ok: true, state: { enabled: true, phase: 'synced' } }));
    await reviewPanel.waitFor({ state: 'hidden' });

    // A mixed device can revoke the remaining opt-in after losing its connection.
    await page.goto(`${origin}/dist/options/options.html?mixed=1&offline=1#climber-lists-sync`);
    await page.waitForFunction(() => {
        const input = document.querySelector<HTMLInputElement>('#climber-lists-sync-enable');
        return input?.indeterminate && !input.disabled;
    });
    await toggle.press('Space');
    await page.waitForFunction(() => {
        const input = document.querySelector<HTMLInputElement>('#climber-lists-sync-enable');
        return input?.disabled && !input.checked && !input.indeterminate;
    });
    await page.locator('#favorites-backup').filter({ hasText: 'Back up now' }).waitFor();
    assert.deepEqual(failures, [], 'settings async focus defects');
}
