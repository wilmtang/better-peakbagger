// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://options.better-peakbagger.test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { settingsSchema } from '../../src/settings/settings-schema.ts';
import { settingsTransfer } from '../../src/settings/settings-transfer.ts';
import * as helpers from '../helpers/options-page.mts';
import { rect, type ChromeStub, type LoadPage, type PageDom, type PageElement, type StubMessage, type WaitFor } from '../helpers/page-types.mts';
import { EXPERIMENTAL_FEATURES, EXPERIMENTAL_FEATURE_IDS } from '../../src/settings/experimental-features.ts';

// The JavaScript helpers infer their signatures from defaults; these are the
// contracts the tests rely on (see page-types.mts).
const { registerCleanup, root, makeCacheStorage } = helpers;
const el = helpers.el as unknown as (dom: PageDom, id: string) => PageElement;
const waitFor = helpers.waitFor as unknown as WaitFor;
const withGithubBackground = helpers.withGithubBackground as unknown as
    (status: Record<string, unknown>, options?: { grant?: boolean; ascentCount?: number }) => (chrome: ChromeStub) => void;
const loadOptions = helpers.loadOptions as unknown as LoadPage;
type Reply = (response: unknown) => void;

registerCleanup();

test('General display controls default on and save independent synced preferences', async () => {
    const dom = await loadOptions({});
    for (const [id, key] of [['show-sun-moon', 'showSunMoon'], ['show-weather', 'showWeather'], ['show-snotel', 'showSnotel']]) {
        const control = el(dom, id);
        assert.equal(control.closest('section')!.id, 'general');
        assert.equal(control.labels.length, 1, 'the checkbox has one concise accessible name');
        assert.equal(control.checked, true);
        control.checked = false; control.dispatchEvent(new dom.window.Event('change'));
        await waitFor(dom, () => dom.chrome._store.bpbSettings[key] === false);
    }
    const restored = await loadOptions({ showSunMoon: false, showWeather: false });
    assert.equal(el(restored, 'show-sun-moon').checked, false);
    assert.equal(el(restored, 'show-weather').checked, false);
    assert.equal(el(restored, 'experimental-summitCloud').checked, false, 'legacy weather opt-out keeps cloud requests off');
    assert.equal(el(restored, 'show-snotel').checked, false, 'legacy weather opt-out also keeps SNOTEL off');
    el(restored, 'show-weather').checked = true;
    el(restored, 'show-weather').dispatchEvent(new restored.window.Event('change'));
    await waitFor(restored, () => restored.chrome._store.bpbSettings.showWeather === true);
    assert.equal(restored.chrome._store.bpbSettings.showSunMoon, false);
    assert.equal(restored.chrome._store.bpbSettings.showSnotel, false);
    el(restored, 'show-snotel').checked = true;
    el(restored, 'show-snotel').dispatchEvent(new restored.window.Event('change'));
    await waitFor(restored, () => restored.chrome._store.bpbSettings.showSnotel === true);
    assert.equal(restored.chrome._store.bpbSettings.showWeather, true);
});

test('settings GitHub controls back up, confirm restore, and persist automatic backup', async () => {
    const messages: StubMessage[] = [];
    const status: Record<string, unknown> = {
        connected: true,
        hasToken: true,
        repo: { owner: 'ada', name: 'peaks', fullName: 'ada/peaks' },
    };
    const restored = settingsTransfer.buildPayload({ theme: 'light', units: 'metric' }, {
        extensionVersion: '3.0.0',
        exportedAt: '2026-07-22T12:00:00.000Z'
    } as Parameters<typeof settingsTransfer.buildPayload>[1]);
    const dom = await loadOptions({ theme: 'dark', units: 'imperial' }, {
        prepareChrome: (chrome: ChromeStub) => {
            chrome.permissions = { request: async () => true, contains: async () => true, remove: async () => true };
            chrome.runtime.sendMessage = (message: StubMessage, callback?: Reply) => {
                messages.push(structuredClone(message));
                let reply = {};
                if (message.type === 'GITHUB_AUTH_STATUS') reply = status;
                if (message.type === 'GITHUB_SETTINGS_BACKUP') reply = {
                    ok: true,
                    result: { repo: 'ada/peaks', signature: settingsTransfer.signature({ theme: 'dark', units: 'imperial' }), path: 'settings.json', commitUrl: 'https://github.com/ada/peaks/commit/settings123' }
                };
                if (message.type === 'GITHUB_SETTINGS_RESTORE') reply = {
                    ok: true,
                    content: settingsTransfer.serialize(restored),
                    scope: 'fixture-scope',
                };
                if (message.type === 'GITHUB_SETTINGS_RESTORED') reply = { ok: true };
                if (typeof callback === 'function') Promise.resolve().then(() => callback(reply));
                return Promise.resolve(reply);
            };
        }
    });

    await waitFor(dom, () => !el(dom, 'settings-backup-github-actions').hidden);
    assert.match(el(dom, 'settings-backup-github-status').textContent, /settings\.json.*ada\/peaks/);

    el(dom, 'settings-backup-github-backup').click();
    await waitFor(dom, () => messages.some(message => message.type === 'GITHUB_SETTINGS_BACKUP'));
    assert.deepEqual(messages.find(message => message.type === 'GITHUB_SETTINGS_BACKUP'), {
        type: 'GITHUB_SETTINGS_BACKUP'
    });
    await waitFor(dom, () => /Settings backed up ✓/.test(el(dom, 'settings-backup-github-status').textContent));
    const commitLink = el(dom, 'settings-backup-github-status').querySelector('a');
    assert.equal(commitLink.textContent, 'View commit');
    assert.equal(commitLink.getAttribute('href'), 'https://github.com/ada/peaks/commit/settings123');
    assert.equal(commitLink.getAttribute('target'), '_blank');
    assert.equal(commitLink.getAttribute('rel'), 'noopener noreferrer');
    await waitFor(dom, () => !el(dom, 'settings-backup-github-restore').disabled);

    el(dom, 'settings-backup-github-restore').focus();
    el(dom, 'settings-backup-github-restore').click();
    await waitFor(dom, () => el(dom, 'settings-backup-confirmation').hidden === false);
    assert.equal(el(dom, 'settings-backup-confirmation-action').textContent, 'Restore');
    assert.equal(el(dom, 'settings-backup-confirm').textContent, 'Restore settings');
    assert.match(el(dom, 'settings-backup-confirmation').textContent,
        /settings\.json from ada\/peaks.*Replaces your current settings/s);
    assert.equal(dom.chrome._store.bpbSettings.theme, 'dark');

    el(dom, 'settings-backup-confirm').focus();
    el(dom, 'settings-backup-confirm').click();
    await waitFor(dom, () => dom.chrome._store.bpbSettings.theme === 'light');
    await waitFor(dom, () => el(dom, 'settings-backup-confirmation').hidden);
    assert.equal(dom.chrome._store.bpbSettings.units, 'metric');
    assert.deepEqual(messages.find(message => message.type === 'GITHUB_SETTINGS_RESTORED'), {
        type: 'GITHUB_SETTINGS_RESTORED',
        content: settingsTransfer.serialize(restored),
        scope: 'fixture-scope',
    }, 'an applied restore must adopt the exact GitHub text and connection it read');
    assert.equal(dom.window.document.activeElement, el(dom, 'settings-backup-github-restore'));
    await waitFor(dom, () => /Newer changes need backup/.test(el(dom, 'settings-backup-github-status').textContent));
    assert.equal(el(dom, 'settings-backup-github-status').querySelector('a'), null,
        'changing settings must clear the success state for the older payload');

    const auto = el(dom, 'settings-backup-auto');
    auto.checked = true;
    auto.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => dom.chrome._localStore.bpbDeviceSettings.settings.autoSettingsBackup === true);
});

test('a settings restore that cannot become the backup baseline says the next backup may ask', async () => {
    const status = { connected: true, hasToken: true, repo: { owner: 'ada', name: 'peaks', fullName: 'ada/peaks' } };
    const content = settingsTransfer.serialize(settingsTransfer.buildPayload({ theme: 'light', units: 'metric' }));
    const dom = await loadOptions({ theme: 'dark' }, {
        prepareChrome: (chrome: ChromeStub) => {
            chrome.permissions = { request: async () => true, contains: async () => true, remove: async () => true };
            chrome.runtime.sendMessage = (message: StubMessage) => {
                if (message.type === 'GITHUB_AUTH_STATUS') return Promise.resolve(status);
                if (message.type === 'GITHUB_SETTINGS_RESTORE') return Promise.resolve({ ok: true, content, scope: 'read-scope' });
                if (message.type === 'GITHUB_SETTINGS_RESTORED') {
                    return Promise.resolve({ ok: false, error: { code: 'connection-changed' } });
                }
                return Promise.resolve({});
            };
        },
    });
    await waitFor(dom, () => !el(dom, 'settings-backup-github-restore').disabled
        && !el(dom, 'settings-backup-github-actions').hidden);
    el(dom, 'settings-backup-github-restore').click();
    await waitFor(dom, () => el(dom, 'settings-backup-confirmation').hidden === false);
    el(dom, 'settings-backup-confirm').click();
    await waitFor(dom, () => el(dom, 'settings-backup-confirmation').hidden);
    assert.equal(dom.chrome._store.bpbSettings.theme, 'light', 'the restore itself still applies');
    assert.equal(el(dom, 'status').textContent,
        'Settings restored from ada/peaks. Back up now may ask before replacing GitHub’s copy.');
});

test('settings backup reports in-row progress before its persistent success state', async () => {
    let finishBackup!: (value: unknown) => void;
    const backupResponse = new Promise(resolve => { finishBackup = resolve; });
    const status: Record<string, unknown> = {
        connected: true,
        hasToken: true,
        repo: { owner: 'ada', name: 'peaks', fullName: 'ada/peaks' },
    };
    const dom = await loadOptions({ theme: 'dark' }, {
        prepareChrome: (chrome: ChromeStub) => {
            chrome.permissions = { request: async () => true, contains: async () => true, remove: async () => true };
            chrome.runtime.sendMessage = (message: StubMessage) => {
                if (message.type === 'GITHUB_AUTH_STATUS') return Promise.resolve(status);
                if (message.type === 'GITHUB_SETTINGS_BACKUP') return backupResponse;
                return Promise.resolve({});
            };
        },
    });

    await waitFor(dom, () => !el(dom, 'settings-backup-github-actions').hidden);
    el(dom, 'settings-backup-github-backup').click();
    await waitFor(dom, () => /Backing up settings to GitHub/.test(el(dom, 'settings-backup-github-status').textContent));
    assert.equal(el(dom, 'settings-backup-github-backup').getAttribute('aria-disabled'), 'true');
    assert.equal(el(dom, 'settings-backup-github-restore').getAttribute('aria-disabled'), 'true');
    assert.equal(el(dom, 'settings-backup-auto').disabled, true);

    finishBackup({
        ok: true,
        result: { repo: 'ada/peaks', signature: settingsTransfer.signature({ theme: 'dark' }), path: 'settings.json', commitUrl: 'https://github.com/ada/peaks/commit/settings456' },
    });
    await waitFor(dom, () => /Settings backed up ✓/.test(el(dom, 'settings-backup-github-status').textContent));
    assert.equal(el(dom, 'settings-backup-github-backup').disabled, false);
    assert.equal(el(dom, 'settings-backup-github-status').querySelector('a').textContent, 'View commit');
});

test('settings GitHub controls point disconnected users to the shared connection', async () => {
    const dom = await loadOptions({}, {
        prepareChrome: withGithubBackground({ connected: false, hasToken: false })
    });
    await waitFor(dom, () => /Connect GitHub above/.test(el(dom, 'settings-backup-github-status').textContent));
    assert.equal(el(dom, 'settings-backup-github-actions').hidden, true);
});

test('settings GitHub controls refresh after an in-page repository selection', async () => {
    let status: Record<string, unknown> = { connected: false, hasToken: false };
    const dom = await loadOptions({}, {
        prepareChrome: (chrome: ChromeStub) => {
            chrome.permissions = { request: async () => true, contains: async () => true, remove: async () => true };
            chrome.runtime.sendMessage = (message: StubMessage, callback?: Reply) => {
                const reply = message.type === 'GITHUB_AUTH_STATUS' ? status : {};
                if (typeof callback === 'function') Promise.resolve().then(() => callback(reply));
                return Promise.resolve(reply);
            };
        }
    });
    await waitFor(dom, () => /Connect GitHub above/.test(el(dom, 'settings-backup-github-status').textContent));

    status = {
        connected: true,
        hasToken: true,
        repo: { owner: 'ada', name: 'peaks', fullName: 'ada/peaks' },
    };
    await dom.chrome.storage.local.set({ bpbGithubAuth: { repo: status.repo } });

    await waitFor(dom, () => !el(dom, 'settings-backup-github-actions').hidden);
    assert.match(el(dom, 'settings-backup-github-status').textContent, /settings\.json.*ada\/peaks/);
});

test('settings GitHub controls hide when the optional host permission is revoked', async () => {
    const dom = await loadOptions({}, {
        prepareChrome: withGithubBackground({
            connected: true,
            hasToken: true,
            repo: { owner: 'ada', name: 'peaks', fullName: 'ada/peaks' },
        }, { grant: false })
    });
    await waitFor(dom, () => /Connect GitHub above/.test(el(dom, 'settings-backup-github-status').textContent));
    assert.equal(el(dom, 'settings-backup-github-actions').hidden, true);
});

test('trip report credit is off by default and persists as an explicit opt-in', async () => {
    const dom = await loadOptions({});
    const checkbox = el(dom, 'add-report-credit');
    const row = checkbox.closest('.row');

    assert.equal(checkbox.checked, false);
    assert.match(row!.querySelector('.title').textContent, /^Support development by crediting Better Peakbagger$/);
    assert.match(row!.querySelector('.desc').textContent, /small, editable store link.*change or remove/i);
    const invalidDom = await loadOptions({ addReportCredit: 'yes' });
    assert.equal(el(invalidDom, 'add-report-credit').checked, false);

    checkbox.checked = true;
    checkbox.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => dom.chrome._store.bpbSettings.addReportCredit === true);
});

test('the 3D map is an ordinary feature, off by default, which discloses external DEM requests', async () => {
    const defaultDom = await loadOptions({});
    const checkbox = el(defaultDom, 'enable-3d-map');
    const row = checkbox.closest('.row');
    assert.equal(checkbox.checked, false);
    assert.match(row!.querySelector('.title').textContent, /^3D map$/);
    assert.doesNotMatch(row!.textContent, /experimental/i);
    assert.equal(row!.closest('.subsection')!.id, 'general-features');
    assert.match(row!.querySelector('.desc').textContent, /ascent maps.*Full Screen GPS maps.*Peak pages/i);
    assert.match(row!.querySelector('.desc').textContent, /Mapterhorn.*Maptoolkit.*viewed map area and request metadata/i);
    assert.deepEqual(Array.from(row!.querySelectorAll('.desc a'), (link: PageElement) => new URL(link.href).hostname), [
        'mapterhorn.com',
        'www.maptoolkit.org'
    ]);

    const invalidDom = await loadOptions({ enable3dMap: 'yes' });
    assert.equal(el(invalidDom, 'enable-3d-map').checked, false);

    checkbox.checked = true;
    checkbox.dispatchEvent(new defaultDom.window.Event('change'));
    await new Promise(r => defaultDom.window.setTimeout(r, 10));
    assert.equal(defaultDom.chrome._store.bpbSettings.enable3dMap, true);
});

test('experimental switches come from the registry and stay on this device', async () => {
    const dom = await loadOptions({ theme: 'dark' });
    const section = el(dom, 'general-experimental');
    assert.equal(section.hidden, false);
    const facing = EXPERIMENTAL_FEATURE_IDS.filter(id => EXPERIMENTAL_FEATURES[id].customerFacing);
    const shown = [...section.querySelectorAll('.row')].filter(row => !row.hidden);
    assert.deepEqual(shown.map(row => row.querySelector('.title').textContent), facing.map(id => EXPERIMENTAL_FEATURES[id].name));
    for (const id of facing) {
        const control = el(dom, `experimental-${id}`);
        assert.equal(control.checked, EXPERIMENTAL_FEATURES[id].defaultOn);
        assert.equal(control.disabled, false);
        assert.equal(control.labels.length, 1);
    }
    const synced = structuredClone(dom.chrome._store.bpbSettings);
    for (const id of facing) {
        const control = el(dom, `experimental-${id}`);
        control.checked = !control.checked; control.dispatchEvent(new dom.window.Event('change'));
    }
    const expected = Object.fromEntries(facing.map(id => [id, !EXPERIMENTAL_FEATURES[id].defaultOn]));
    await waitFor(dom, () => JSON.stringify((dom.chrome._localStore.bpbDeviceSettings?.settings as Record<string, unknown> | undefined)?.experimentalFeatures)
        === JSON.stringify(expected));
    assert.deepEqual(dom.chrome._store.bpbSettings, synced, 'browser sync is untouched');
});

test('the experimental info popup explains where switches are kept', async () => {
    const dom = await loadOptions({});
    const button = el(dom, 'experimental-info-button'), popup = el(dom, 'experimental-info');
    assert.ok(button.getAttribute('aria-label'));
    assert.equal(popup.matches(':popover-open'), false);
    button.click();
    assert.equal(popup.matches(':popover-open'), true);
    assert.match(popup.textContent, /never saved to browser sync or your GitHub backup/);
    assert.match(popup.textContent, /change or disappear in any update/);
    assert.match(popup.textContent, /Export settings/);
    button.click();
    assert.equal(popup.matches(':popover-open'), false);
});

test('a development install shows every experimental feature on and locked', async () => {
    const dom = await loadOptions({ developmentInstall: true, experimentalFeatures: { summitCloud: false } });
    for (const id of EXPERIMENTAL_FEATURE_IDS) {
        const control = el(dom, `experimental-${id}`);
        assert.equal(control.closest('.row')!.hidden, false);
        assert.equal(control.checked, true);
        assert.equal(control.disabled, true);
    }
    assert.equal(el(dom, 'experimental-development-note').hidden, false);
});

test('activity capture settings have documented defaults and persist changes', async () => {
    const dom = await loadOptions({});
    assert.equal(el(dom, 'retain-waypoints').checked, true);
    assert.equal(el(dom, 'fill-ascent-details').checked, true);
    assert.equal(el(dom, 'fill-trip-info').checked, true);
    assert.equal(el(dom, 'fill-wilderness-nights').checked, true);
    assert.equal(el(dom, 'fill-external-url').checked, true);

    el(dom, 'retain-waypoints').checked = false;
    el(dom, 'retain-waypoints').dispatchEvent(new dom.window.Event('change'));
    el(dom, 'fill-ascent-details').checked = false;
    el(dom, 'fill-ascent-details').dispatchEvent(new dom.window.Event('change'));
    el(dom, 'fill-trip-info').checked = false;
    el(dom, 'fill-trip-info').dispatchEvent(new dom.window.Event('change'));
    el(dom, 'fill-wilderness-nights').checked = false;
    el(dom, 'fill-wilderness-nights').dispatchEvent(new dom.window.Event('change'));
    el(dom, 'fill-external-url').checked = false;
    el(dom, 'fill-external-url').dispatchEvent(new dom.window.Event('change'));
    await new Promise(r => dom.window.setTimeout(r, 20));

    assert.equal(dom.chrome._store.bpbSettings.retainWaypoints, false);
    assert.equal(dom.chrome._store.bpbSettings.fillAscentDetails, false);
    assert.equal(dom.chrome._store.bpbSettings.fillTripInfo, false);
    assert.equal(dom.chrome._store.bpbSettings.fillWildernessNights, false);
    assert.equal(dom.chrome._store.bpbSettings.fillExternalUrl, false);
});

test('chart-series select populates from the stored setting', async () => {
    const dom = await loadOptions({ chartDefaultSeries: 'time' });
    assert.equal(el(dom, 'chart-series').value, 'time');
});

test('changing chart-series saves it to chrome.storage', async () => {
    const dom = await loadOptions({ chartDefaultSeries: 'both' });
    const sel = el(dom, 'chart-series');
    sel.value = 'distance';
    sel.dispatchEvent(new dom.window.Event('change'));
    await new Promise(r => dom.window.setTimeout(r, 10));
    assert.equal(dom.chrome._store.bpbSettings.chartDefaultSeries, 'distance');
});

test('an invalid chartDefaultSeries is cleaned to the default', async () => {
    const dom = await loadOptions({ chartDefaultSeries: 'bogus' });
    assert.equal(el(dom, 'chart-series').value, 'both');
});

test('map route appearance populates, enforces a visible casing, and saves edits', async () => {
    const dom = await loadOptions({
        mapRouteColor: '#2457A7',
        mapRouteWidth: 8,
        mapRouteCasingColor: 'not-a-color',
        mapRouteCasingWidth: 4
    });

    assert.equal(el(dom, 'map-route-color').value, '#2457a7');
    assert.equal(el(dom, 'map-route-width').value, '8');
    assert.equal(el(dom, 'map-route-casing-color').value, '#ffffff');
    assert.equal(el(dom, 'map-route-casing-width').value, '10');
    assert.equal(el(dom, 'map-route-casing-width').min, '10');

    const routeWidth = el(dom, 'map-route-width');
    routeWidth.value = '11';
    routeWidth.dispatchEvent(new dom.window.Event('change'));
    await new Promise(r => dom.window.setTimeout(r, 10));
    assert.equal(dom.chrome._store.bpbSettings.mapRouteWidth, 11);
    assert.equal(dom.chrome._store.bpbSettings.mapRouteCasingWidth, 13);
    assert.equal(el(dom, 'map-route-casing-width').min, '13');

    const casingColor = el(dom, 'map-route-casing-color');
    casingColor.value = '#efe8d5';
    casingColor.dispatchEvent(new dom.window.Event('change'));
    await new Promise(r => dom.window.setTimeout(r, 10));
    assert.equal(dom.chrome._store.bpbSettings.mapRouteCasingColor, '#efe8d5');
});

test('map route appearance resets every style control to its default', async () => {
    const defaults = settingsSchema.DEFAULTS;
    const dom = await loadOptions({
        mapRouteColor: '#2457a7',
        mapRouteWidth: 11,
        mapRouteCasingColor: '#efe8d5',
        mapRouteCasingWidth: 20
    });

    el(dom, 'map-route-reset').dispatchEvent(new dom.window.Event('click'));

    await waitFor(dom, () => dom.chrome._store.bpbSettings.mapRouteColor === defaults.mapRouteColor);
    assert.equal(dom.chrome._store.bpbSettings.mapRouteWidth, defaults.mapRouteWidth);
    assert.equal(dom.chrome._store.bpbSettings.mapRouteCasingColor, defaults.mapRouteCasingColor);
    assert.equal(dom.chrome._store.bpbSettings.mapRouteCasingWidth, defaults.mapRouteCasingWidth);
    assert.equal(el(dom, 'map-route-color').value, defaults.mapRouteColor);
    assert.equal(el(dom, 'map-route-width').value, String(defaults.mapRouteWidth));
    assert.equal(el(dom, 'map-route-casing-color').value, defaults.mapRouteCasingColor);
    assert.equal(el(dom, 'map-route-casing-width').value, String(defaults.mapRouteCasingWidth));
    assert.equal(el(dom, 'map-route-casing-width').min, String(defaults.mapRouteWidth + 2));
    assert.equal(el(dom, 'status').textContent, 'Route appearance reset');
});

test('map viewport settings preserve and reset to Peakbagger\'s original size', async () => {
    const dom = await loadOptions({ mapViewportWidth: 100, mapViewportHeight: 2000 });
    assert.equal(el(dom, 'map-viewport-width').value, '450');
    assert.equal(el(dom, 'map-viewport-height').value, '720');

    const width = el(dom, 'map-viewport-width');
    width.value = '900';
    width.dispatchEvent(new dom.window.Event('change'));
    await new Promise(r => dom.window.setTimeout(r, 10));
    assert.equal(dom.chrome._localStore.bpbDeviceSettings.settings.mapViewportWidth, 900);

    const height = el(dom, 'map-viewport-height');
    height.value = '560';
    height.dispatchEvent(new dom.window.Event('change'));
    await new Promise(r => dom.window.setTimeout(r, 10));
    assert.equal(dom.chrome._localStore.bpbDeviceSettings.settings.mapViewportHeight, 560);

    el(dom, 'map-viewport-reset').dispatchEvent(new dom.window.Event('click'));
    await new Promise(r => dom.window.setTimeout(r, 10));
    assert.equal(dom.chrome._localStore.bpbDeviceSettings.settings.mapViewportWidth, 450);
    assert.equal(dom.chrome._localStore.bpbDeviceSettings.settings.mapViewportHeight, 450);
    assert.equal(el(dom, 'status').textContent, 'Map size reset');
});

test('map layer memory is opt-in and disabling it forgets the saved layer', async () => {
    const defaultDom = await loadOptions({});
    assert.equal(el(defaultDom, 'remember-map-layer').checked, false);
    const invalidDom = await loadOptions({ rememberMapLayer: true, mapLastLayer: 'javascript:bad' });
    assert.equal(settingsSchema.clean(invalidDom.chrome._store.bpbSettings).mapLastLayer, '');

    const dom = await loadOptions({ rememberMapLayer: true, mapLastLayer: 'L_OT', rememberedAscentMaptoolkit: true });
    const checkbox = el(dom, 'remember-map-layer');
    assert.equal(checkbox.checked, true);
    assert.equal(dom.chrome._localStore.bpbDeviceSettings.settings.rememberedAscentMaptoolkit, true);
    checkbox.checked = false;
    checkbox.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => dom.chrome._store.bpbSettings.rememberMapLayer === false);
    assert.equal(dom.chrome._store.bpbSettings.rememberMapLayer, false);
    assert.equal(dom.chrome._store.bpbSettings.mapLastLayer, '');
    assert.equal(dom.chrome._localStore.bpbDeviceSettings.settings.rememberedAscentMaptoolkit, false);
});

test('3D terrain cache stays hidden until enabled and reports current device usage', async () => {
    const css = await readFile(path.join(root, 'options', 'options.css'), 'utf8');
    assert.match(css, /#terrain-cache-row\[hidden\]\s*{\s*display:\s*none;\s*}/);

    const emptyCache = makeCacheStorage();
    const defaultDom = await loadOptions({}, { cacheStorage: emptyCache });
    const row = el(defaultDom, 'terrain-cache-row');
    assert.equal(row.hidden, true);
    assert.equal(emptyCache.keyCalls, 0, 'hidden cache settings should not inspect CacheStorage');

    const enable = el(defaultDom, 'enable-3d-map');
    enable.checked = true;
    enable.dispatchEvent(new defaultDom.window.Event('change'));
    await waitFor(defaultDom, () => el(defaultDom, 'terrain-cache-usage').textContent === 'Current cache: Empty');
    assert.equal(row.hidden, false);

    enable.checked = false;
    enable.dispatchEvent(new defaultDom.window.Event('change'));
    assert.equal(row.hidden, true, 'the cache row should hide immediately when 3D is disabled');

    const firstUrl = 'https://tiles.mapterhorn.com/14/2651/5947.webp';
    const secondUrl = 'https://tiles.mapterhorn.com/14/2651/5948.webp';
    const cacheStorage = makeCacheStorage({
        [firstUrl]: 1024 * 1024,
        [secondUrl]: 512 * 1024
    });
    const usageDom = await loadOptions({ enable3dMap: true }, { cacheStorage });
    await waitFor(usageDom, () => el(usageDom, 'terrain-cache-usage').textContent === 'Current cache: 1.5 MB');
    assert.equal(el(usageDom, 'terrain-cache-row').hidden, false);
    assert.match(usageDom.window.document.querySelector('.cache-limit').textContent, /Limit\s*MB/);
    assert.equal(el(usageDom, 'terrain-cache-limit').value, '512');

    cacheStorage.entries.set('https://tiles.mapterhorn.com/14/2651/5949.webp', 512 * 1024);
    await usageDom.chrome.storage.local.set({ bpbMapterhornDemIndexV1: {} });
    await waitFor(usageDom, () => el(usageDom, 'terrain-cache-usage').textContent === 'Current cache: 2.0 MB');
});

test('3D terrain cache limit remains bounded and persists edits', async () => {
    const defaultDom = await loadOptions({ enable3dMap: true });
    assert.equal(el(defaultDom, 'terrain-cache-limit').value, '512');

    const invalidDom = await loadOptions({ enable3dMap: true, terrainCacheLimitMb: 9000 });
    assert.equal(el(invalidDom, 'terrain-cache-limit').value, '2048');

    const dom = await loadOptions({ enable3dMap: true, terrainCacheLimitMb: 768 });
    const limit = el(dom, 'terrain-cache-limit');
    assert.equal(limit.value, '768');
    limit.value = '0';
    limit.dispatchEvent(new dom.window.Event('change'));
    await new Promise(r => dom.window.setTimeout(r, 10));
    assert.equal(dom.chrome._localStore.bpbDeviceSettings.settings.terrainCacheLimitMb, 0);
});

test('the removed "minimum trip-report words" control is gone', async () => {
    const dom = await loadOptions({});
    assert.equal(el(dom, 'minwords'), null);
});

test('provider and filter order controls save independently and reflect remote changes', async () => {
    const dom = await loadOptions({});
    const providers = el(dom, 'map-provider-order');
    const ids = (list: PageElement) => [...(list.children as HTMLCollectionOf<HTMLElement>)].map(row => row.dataset.orderItem);
    const gaia = providers.querySelector('[data-order-item="gaia"]');
    assert.equal(providers.querySelectorAll('input:checked').length, 4);
    gaia.querySelector('.order-grip').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await waitFor(dom, () => (dom.chrome._store.bpbSettings.mapProviderOrder as string[] | undefined)?.[0] === 'onx');
    assert.deepEqual(ids(providers), ['onx', 'gaia', 'alltrails', 'caltopo']);
    await waitFor(dom, () => !gaia.querySelector('input').disabled);
    gaia.querySelector('input').click();
    await waitFor(dom, () => Array.isArray(dom.chrome._store.bpbSettings.mapProvidersEnabled) && !dom.chrome._store.bpbSettings.mapProvidersEnabled.includes('gaia'));
    const peak = el(dom, 'beta-peak-order');
    peak.querySelector('[data-order-item="beta"] .order-grip').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await waitFor(dom, () => (dom.chrome._store.bpbSettings.betaPeakFilterOrder as string[] | undefined)?.[3] === 'beta');
    const personal = el(dom, 'beta-personal-order');
    assert.deepEqual(ids(personal), ['gps', 'tr', 'link', 'beta', 'month']);
    const month = personal.querySelector('[data-order-item="month"] .order-grip');
    assert.equal(month.getAttribute('aria-label'), 'Reorder Ascent month');
    month.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await waitFor(dom, () => (dom.chrome._store.bpbSettings.betaPersonalFilterOrder as string[] | undefined)?.[3] === 'month');
    assert.deepEqual(ids(peak), ['fav', 'gps', 'tr', 'beta', 'link', 'month']);
    await dom.chrome.storage.sync.set({ bpbSettings: settingsSchema.clean({
        mapProviderOrder: ['caltopo'], mapProvidersEnabled: [], betaPeakFilterOrder: ['month'],
    }) });
    assert.deepEqual(ids(peak), ['month', 'fav', 'gps', 'tr', 'link', 'beta']);
    assert.equal(ids(providers)[0], 'caltopo');
    assert.equal(providers.querySelectorAll('input:checked').length, 0);
});

test('keyboard reordering keeps focus on the grip at the first position', async () => {
    const dom = await loadOptions({});
    const grip = el(dom, 'map-provider-order').querySelector('[data-order-item="onx"] .order-grip');
    grip.focus();
    grip.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await waitFor(dom, () => (dom.chrome._store.bpbSettings.mapProviderOrder as string[] | undefined)?.[0] === 'onx');
    await waitFor(dom, () => grip.getAttribute('aria-disabled') === 'false');
    assert.equal(dom.window.document.activeElement, grip);
    assert.match(grip.getAttribute('aria-label')!, /Reorder onX/);
    assert.match(dom.window.document.getElementById(grip.getAttribute('aria-describedby')!).textContent, /Up and Down/);
});

const orderDragFixture = async () => {
    const dom = await loadOptions({}, { prepareWindow: (win: PageDom['window']) => {
        win.requestAnimationFrame = (callback: FrameRequestCallback) => win.setTimeout(() => callback(0), 16);
        win.cancelAnimationFrame = (id: number) => win.clearTimeout(id);
    } });
    const list = el(dom, 'map-provider-order');
    list.getBoundingClientRect = () => rect({ top: 0, bottom: 192 });
    for (const row of list.children as HTMLCollectionOf<HTMLElement>) {
        Object.defineProperty(row, 'offsetTop', { get: () => [...list.children].indexOf(row) * 48 });
        Object.defineProperty(row, 'offsetHeight', { get: () => 44 });
        row.getBoundingClientRect = () => rect({ top: row.offsetTop, bottom: row.offsetTop + 44 });
    }
    const pointer = (target: EventTarget, type: string, y: number) => target.dispatchEvent(new dom.window.MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, clientY: y,
    }));
    const ids = () => [...(list.children as HTMLCollectionOf<HTMLElement>)].map(row => row.dataset.orderItem);
    return { dom, list, pointer, ids };
};

test('grip drag previews order and only saves on release without toggling providers', async () => {
    const { dom, list, pointer, ids } = await orderDragFixture();
    const grip = list.querySelector('[data-order-item="caltopo"] .order-grip');
    pointer(grip, 'pointerdown', 166);
    pointer(dom.window, 'pointermove', 162);
    assert.equal(list.hasAttribute('data-reordering'), false, 'a small movement is still a click');
    pointer(dom.window, 'pointermove', 18);
    assert.equal(list.hasAttribute('data-reordering'), true);
    assert.deepEqual(ids(), ['caltopo', 'gaia', 'onx', 'alltrails']);
    assert.equal(dom.chrome._store.bpbSettings.mapProviderOrder, undefined, 'preview does not write settings');
    await dom.chrome.storage.sync.set({ bpbSettings: settingsSchema.clean({ theme: 'dark' }) });
    assert.equal(list.hasAttribute('data-reordering'), true, 'unrelated settings updates preserve the drag');
    pointer(dom.window, 'pointerup', 18);
    await waitFor(dom, () => (dom.chrome._store.bpbSettings.mapProviderOrder as string[] | undefined)?.[0] === 'caltopo');
    assert.equal(list.hasAttribute('data-reordering'), false);
    assert.equal(list.querySelectorAll('input:checked').length, 4);
});

test('Escape, pointer cancellation, and remote order changes discard drag previews', async () => {
    for (const cancel of ['escape', 'pointercancel', 'remote']) {
        const { dom, list, pointer, ids } = await orderDragFixture();
        pointer(list.querySelector('[data-order-item="caltopo"] .order-grip'), 'pointerdown', 166);
        pointer(dom.window, 'pointermove', 18);
        if (cancel === 'escape') dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
        else if (cancel === 'remote') await dom.chrome.storage.sync.set({ bpbSettings: settingsSchema.clean({ mapProviderOrder: ['onx'] }) });
        else pointer(dom.window, 'pointercancel', 18);
        assert.equal(list.hasAttribute('data-reordering'), false);
        assert.deepEqual(ids(), cancel === 'remote' ? ['onx', 'gaia', 'alltrails', 'caltopo'] : ['gaia', 'onx', 'alltrails', 'caltopo']);
        if (cancel !== 'remote') assert.equal(dom.chrome._store.bpbSettings.mapProviderOrder, undefined);
    }
});

test('dragging from a checkbox never starts a reorder', async () => {
    const { dom, list, pointer, ids } = await orderDragFixture();
    const check = list.querySelector('input');
    pointer(check, 'pointerdown', 20);
    pointer(dom.window, 'pointermove', 180);
    pointer(dom.window, 'pointerup', 180);
    assert.deepEqual(ids(), ['gaia', 'onx', 'alltrails', 'caltopo']);
    assert.equal(list.hasAttribute('data-reordering'), false);
    check.click();
    await waitFor(dom, () => Array.isArray(dom.chrome._store.bpbSettings.mapProvidersEnabled) && !dom.chrome._store.bpbSettings.mapProvidersEnabled.includes('gaia'));
    assert.deepEqual(ids(), ['gaia', 'onx', 'alltrails', 'caltopo']);
});

test('viewport focus moving to a grip preserves a drag but leaving the window cancels it', async () => {
    const { dom, list, pointer, ids } = await orderDragFixture();
    const grip = list.querySelector('[data-order-item="caltopo"] .order-grip');
    pointer(grip, 'pointerdown', 166);
    pointer(dom.window, 'pointermove', 18);
    dom.window.dispatchEvent(new dom.window.FocusEvent('blur', { relatedTarget: grip }));
    assert.equal(list.hasAttribute('data-reordering'), true);
    assert.deepEqual(ids(), ['caltopo', 'gaia', 'onx', 'alltrails']);
    dom.window.dispatchEvent(new dom.window.FocusEvent('blur'));
    assert.equal(list.hasAttribute('data-reordering'), false);
    assert.deepEqual(ids(), ['gaia', 'onx', 'alltrails', 'caltopo']);
    assert.equal(dom.chrome._store.bpbSettings.mapProviderOrder, undefined);
});

test('a failed drag save restores the confirmed order and reports the failure', async () => {
    const { dom, list, pointer, ids } = await orderDragFixture();
    dom.chrome.storage.sync.set = async () => { throw new Error('storage write failed'); };
    const grip = list.querySelector('[data-order-item="caltopo"] .order-grip');
    pointer(grip, 'pointerdown', 166);
    pointer(dom.window, 'pointermove', 18);
    pointer(dom.window, 'pointerup', 18);
    await waitFor(dom, () => el(dom, 'status-error-text').textContent.includes('couldn’t be saved'));
    await waitFor(dom, () => grip.getAttribute('aria-disabled') === 'false');
    assert.deepEqual(ids(), ['gaia', 'onx', 'alltrails', 'caltopo']);
    assert.equal(list.querySelectorAll('input:checked').length, 4);
    assert.equal(dom.window.document.activeElement, grip);
});

test('timestamp removal is an Options preference stored in browser sync', async () => {
    const dom = await loadOptions({});
    const control = el(dom, 'remove-gpx-timestamps');
    assert.equal(control.checked, false);
    assert.equal(control.closest('.subsection')!.id, 'capture-gpx');
    control.checked = true;
    control.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => dom.chrome._store.bpbSettings.removeGpxTimestamps === true);
    const restored = await loadOptions({ removeGpxTimestamps: true });
    assert.equal(el(restored, 'remove-gpx-timestamps').checked, true);
});

test('the General Garmin switch stops imports while keeping connection management reachable', async () => {
    const dom = await loadOptions({});
    const control = el(dom, 'enable-garmin-inbox');
    assert.equal(control.checked, true);
    assert.equal(control.closest('section')!.id, 'general');
    control.checked = false; control.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => el(dom, 'garmin-key').disabled);
    assert.equal(dom.chrome._store.bpbSettings.enableGarminInbox, false);
    assert.equal(el(dom, 'capture-garmin').hidden, false);
    assert.equal(dom.window.document.querySelector('a[href="#capture-garmin"]').closest('li')!.hidden, false);
    control.checked = true; control.dispatchEvent(new dom.window.Event('change'));
    await waitFor(dom, () => !el(dom, 'garmin-key').disabled);
    const disabled = await loadOptions({ enableGarminInbox: false }, { hash: '#capture-garmin' });
    assert.equal(el(disabled, 'capture-garmin').hidden, false);
    assert.equal(el(disabled, 'garmin-key').disabled, true);
    assert.equal(disabled.window.location.hash, '#capture-garmin');
});
