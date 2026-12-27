// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://options.better-peakbagger.test
import test from 'node:test';
import assert from 'node:assert/strict';
import { SLOPE_TRADEOFF } from '../../src/maps/slope-accuracy.ts';
import { loadOptions, el, waitFor, registerCleanup, type OptionsPage } from '../helpers/options-page.mts';

registerCleanup();
const device = (slopeSource: string) => ({ bpbDeviceSettings: { schemaVersion: 1, settings: { slopeSource } } });
const radios = (dom: OptionsPage) => [...dom.window.document.querySelectorAll('input[name="slope-source"]')] as unknown as HTMLInputElement[];
const checked = (dom: OptionsPage) => radios(dom).find(radio => radio.checked)?.value ?? null;
const saved = (dom: OptionsPage) => (dom.chrome._localStore.bpbDeviceSettings as unknown as { settings: { slopeSource?: string } } | undefined)?.settings.slopeSource;
const ready = (dom: OptionsPage) => waitFor(dom, () => radios(dom).every(radio => !radio.disabled));

test('Slope angle source describes both choices, saves on this device and announces it', async () => {
    const dom = await loadOptions({}, { prepareChrome: chrome => { chrome._store.bpbSettings.slopeSource = 'usgs'; } });
    await ready(dom);
    assert.equal(checked(dom), 'aws', 'a synced value is not this device’s choice');
    const group = el(dom, 'slope-source');
    assert.equal(group.closest('#map-chart-map') !== null, true);
    assert.equal(el(dom, 'slope-source-tradeoff').textContent, SLOPE_TRADEOFF, 'Settings and the map dialog state one tradeoff');
    for (const radio of radios(dom)) {
        const described = radio.getAttribute('aria-describedby')!.split(' ').map(id => el(dom, id).textContent).join(' ');
        assert.match(described, /elevation data/); assert.match(described, /the provider receives the area you’re viewing/);
        assert.equal(radio.closest('label') !== null, true);
    }
    assert.equal(dom.window.document.querySelectorAll('#slope-source-comparison tbody th[scope="row"]').length, 6);
    assert.equal(dom.window.document.querySelectorAll('.bpb-slope-current:not([hidden])').length, 0, 'Settings marks no map’s zoom');
    radios(dom)[1].focus(); radios(dom)[1].click();
    assert.equal(checked(dom), 'usgs', 'the choice shows at once');
    await waitFor(dom, () => saved(dom) === 'usgs');
    await waitFor(dom, () => el(dom, 'status').textContent === 'Slope source saved.');
    assert.equal(dom.chrome._store.bpbSettings.slopeSource, 'usgs', 'the planted synced value is untouched');
    assert.equal(dom.window.document.activeElement === (radios(dom)[1] as unknown), true);
});

test('a failed slope save restores the confirmed choice without a second message', async () => {
    const dom = await loadOptions({}, { local: device('usgs') });
    await ready(dom); assert.equal(checked(dom), 'usgs');
    dom.chrome.storage.local.set = async () => { throw new Error('write failed'); };
    radios(dom)[0].click();
    await waitFor(dom, () => /slope source/.test(el(dom, 'status-error-text').textContent));
    assert.equal(el(dom, 'status-error-text').textContent, 'Couldn’t save the slope source. Try again.');
    assert.equal(checked(dom), 'usgs'); assert.equal(saved(dom), 'usgs');
});

test('rapid slope choices send one write at a time and keep the last', async () => {
    const writes: unknown[] = [], releases: (() => void)[] = [];
    const dom = await loadOptions();
    const set = dom.chrome.storage.local.set;
    dom.chrome.storage.local.set = async (values: Record<string, unknown>) => {
        const next = (values.bpbDeviceSettings as { settings: { slopeSource: string } } | undefined)?.settings.slopeSource;
        if (next) { writes.push(next); await new Promise<void>(resolve => { releases.push(resolve); }); }
        return set(values);
    };
    await ready(dom);
    radios(dom)[1].click(); await waitFor(dom, () => releases.length === 1);
    radios(dom)[0].click(); radios(dom)[1].click(); radios(dom)[0].click();
    assert.deepEqual(writes, ['usgs'], 'unsent choices wait'); assert.equal(checked(dom), 'aws');
    releases[0](); await waitFor(dom, () => releases.length === 2);
    assert.deepEqual(writes, ['usgs', 'aws']); assert.equal(checked(dom), 'aws', 'an older completion never flips the selection');
    releases[1](); await waitFor(dom, () => el(dom, 'status').textContent === 'Slope source saved.');
    assert.equal(checked(dom), 'aws'); assert.equal(saved(dom), 'aws');
});

test('an unreadable slope source selects nothing until Retry reads it', async () => {
    let fail = true;
    const dom = await loadOptions({}, { local: device('usgs'), prepareChrome: chrome => {
        const get = chrome.storage.local.get.bind(chrome.storage.local);
        chrome.storage.local.get = (async (key: unknown) => {
            if (fail && JSON.stringify(key).includes('bpbDeviceSettings')) throw new Error('read failed');
            return get(key as never);
        }) as typeof chrome.storage.local.get;
    } });
    await waitFor(dom, () => !el(dom, 'slope-source-failure').hidden);
    assert.equal(checked(dom), null, 'the default is never shown as the user’s choice');
    assert.equal(radios(dom).every(radio => radio.disabled), true);
    const retry = el(dom, 'slope-source-retry'); retry.focus(); retry.click();
    await waitFor(dom, () => retry.getAttribute('aria-disabled') === 'false');
    assert.equal(el(dom, 'slope-source-failure').hidden, false);
    fail = false; retry.click(); await ready(dom);
    assert.equal(checked(dom), 'usgs'); assert.equal(el(dom, 'slope-source-failure').hidden, true);
    assert.equal(dom.window.document.activeElement === (radios(dom)[1] as unknown), true, 'focus moves to the restored choice');
});
