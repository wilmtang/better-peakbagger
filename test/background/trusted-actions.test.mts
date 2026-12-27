// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';

import { trustedActions as TrustedActions } from '../../src/background/trusted-actions.ts';
import type { TrustedActionSender } from '../../src/background/trusted-actions.ts';
import { createPackagedPageMatcher } from '../../src/background/sender-policy.ts';
import { PEAK_MAP_PAGE } from '../../src/maps/standalone/peak-map-path.ts';

// A result's token whichever variant it is; a refused result has none, which
// is what a case reusing it proves.
const token = (result: object) => (result as { token?: string }).token;
const grant = (result: object) => (result as { grantToken?: string }).grantToken;

const peakbagger = (tabId = 5, frameId = 0, documentId = 'document-a') => ({
    tab: { id: tabId },
    frameId,
    documentId,
    url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=1',
});

const createStorage = () => {
    const values: Record<string, unknown> = {};
    return {
        values,
        area: {
            async get(key: string) { return { [key]: structuredClone(values[key]) }; },
            async set(patch: Record<string, unknown>) { Object.assign(values, structuredClone(patch)); },
        },
    };
};

const create = ({ storage = createStorage(), start = 1000 } = {}) => {
    let current = start;
    let sequence = 0;
    const actions = TrustedActions.create({
        storage: () => storage.area,
        isPeakbaggerSender: (sender: TrustedActionSender | null | undefined) => sender?.url?.startsWith('https://www.peakbagger.com/') === true,
        now: () => current,
        randomToken: () => `token-${++sequence}`,
    });
    return { actions, storage, advance: (ms: number) => { current += ms; } };
};

test('the standalone map receives only map-settings and custom-layer capabilities, from its exact top-level page', () => {
    const extension = { runtime: { id: 'extension', getURL: (path: string) => 'chrome-extension://extension/' + path } };
    const isStandalone = createPackagedPageMatcher(extension, [PEAK_MAP_PAGE]);
    const { ACTIONS } = TrustedActions;
    const storage = createStorage();
    const actions = TrustedActions.create({ storage: () => storage.area, isPeakbaggerSender: () => false, isCustomMapSender: isStandalone });
    const page = { id: 'extension', tab: { id: 5 }, frameId: 0, documentId: 'map', url: extension.runtime.getURL(PEAK_MAP_PAGE) };
    for (const action of [ACTIONS.CUSTOM_LAYER_ACCESS, ACTIONS.CUSTOM_LAYER_REFRESH, ACTIONS.CUSTOM_LAYER_SETTINGS, ACTIONS.MAP_SETTINGS]) {
        const request = { action, generation: 'map-action' };
        const issued = actions.issue(request, page);
        assert.equal(issued.ok, true);
        assert.equal(actions.consumeCapability({ ...request, activationToken: token(issued) }, page, action), true);
        assert.equal(actions.issue(request, { ...page, frameId: 1 }).ok, false);
        assert.equal(actions.issue(request, { ...page, url: extension.runtime.getURL(PEAK_MAP_PAGE + '.other') }).ok, false);
        assert.equal(actions.issue(request, { ...page, id: 'foreign-extension' }).ok, false);
    }
    assert.equal(actions.issue({ action: ACTIONS.ASCENT_BACKUP, generation: 'ascent' }, page).ok, false);
});

test('activation capabilities are sender-bound, generation-bound, short-lived, and one-use', async () => {
    const { actions, advance } = create();
    const sender = peakbagger();
    const issued = actions.issue({ action: TrustedActions.ACTIONS.ASCENT_BACKUP, generation: '1' }, sender);

    assert.deepEqual(issued, { ok: true, token: 'token-1', expiresAt: 6000 });
    assert.equal(actions.consumeCapability({
        activationToken: token(issued),
        generation: '1',
    }, peakbagger(9), TrustedActions.ACTIONS.ASCENT_BACKUP), false);
    assert.equal(actions.consumeCapability({
        activationToken: token(issued),
        generation: '1',
    }, sender, TrustedActions.ACTIONS.ASCENT_BACKUP), false, 'a mismatch consumes the token');

    const wrongGeneration = actions.issue({
        action: TrustedActions.ACTIONS.BETA_SETTINGS,
        generation: 'settings-1',
    }, sender);
    assert.equal(actions.consumeCapability({
        activationToken: token(wrongGeneration),
        generation: 'settings-2',
    }, sender, TrustedActions.ACTIONS.BETA_SETTINGS), false);

    const expired = actions.issue({ action: TrustedActions.ACTIONS.BETA_SETTINGS, generation: 'settings-3' }, sender);
    advance(TrustedActions.CAPABILITY_TTL_MS);
    assert.equal(actions.consumeCapability({
        activationToken: token(expired),
        generation: 'settings-3',
    }, sender, TrustedActions.ACTIONS.BETA_SETTINGS), false);
});

test('workflow grants survive worker restart but remain bound and revocable', async () => {
    const first = create();
    const sender = peakbagger();
    const issued = first.actions.issue({
        action: TrustedActions.ACTIONS.PROFILE_BACKUP,
        generation: 'profile-4',
    }, sender);
    const begun = await first.actions.begin({
        action: TrustedActions.ACTIONS.PROFILE_BACKUP,
        generation: 'profile-4',
        activationToken: token(issued),
    }, sender);

    assert.equal(begun.ok, true);
    const restarted = create({ storage: first.storage });
    assert.equal(await restarted.actions.consumeGrant({
        grantToken: grant(begun),
        generation: 'profile-4',
    }, peakbagger(5, 0, 'document-b'), TrustedActions.ACTIONS.PROFILE_BACKUP), false);

    const replacementIssued = restarted.actions.issue({
        action: TrustedActions.ACTIONS.PROFILE_BACKUP,
        generation: 'profile-5',
    }, sender);
    const replacement = await restarted.actions.begin({
        action: TrustedActions.ACTIONS.PROFILE_BACKUP,
        generation: 'profile-5',
        activationToken: token(replacementIssued),
    }, sender);
    assert.equal(await restarted.actions.consumeGrant({
        grantToken: grant(replacement),
        generation: 'profile-5',
    }, sender, TrustedActions.ACTIONS.PROFILE_BACKUP), true);
    assert.deepEqual(await restarted.actions.end({
        grantToken: grant(replacement),
        generation: 'profile-5',
    }, sender), { ok: true });
    assert.equal(await restarted.actions.consumeGrant({
        grantToken: grant(replacement),
        generation: 'profile-5',
    }, sender, TrustedActions.ACTIONS.PROFILE_BACKUP), false);
});

test('one-use workflow grants cannot be replayed and tab cleanup revokes authority', async () => {
    const { actions } = create();
    const sender = peakbagger();
    const beginGrant = async (generation: string) => {
        const issued = actions.issue({
            action: TrustedActions.ACTIONS.ASCENT_BACKUP,
            generation,
        }, sender);
        return actions.begin({
            action: TrustedActions.ACTIONS.ASCENT_BACKUP,
            generation,
            activationToken: token(issued),
        }, sender);
    };

    const oneUse = await beginGrant('ascent-1');
    const message = { grantToken: grant(oneUse), generation: 'ascent-1' };
    assert.equal(await actions.consumeGrant(
        message,
        sender,
        TrustedActions.ACTIONS.ASCENT_BACKUP,
        { oneUse: true },
    ), true);
    assert.equal(await actions.consumeGrant(
        message,
        sender,
        TrustedActions.ACTIONS.ASCENT_BACKUP,
        { oneUse: true },
    ), false);

    const forgotten = await beginGrant('ascent-2');
    await actions.forgetTab(5);
    assert.equal(await actions.consumeGrant({
        grantToken: grant(forgotten),
        generation: 'ascent-2',
    }, sender, TrustedActions.ACTIONS.ASCENT_BACKUP), false);
});

for (const [name, action] of [
    ['CalTopo', TrustedActions.ACTIONS.CALTOPO_IMPORT],
    ['AllTrails', TrustedActions.ACTIONS.ALLTRAILS_IMPORT],
    ['Gaia', TrustedActions.ACTIONS.GAIA_IMPORT],
    ['onX', TrustedActions.ACTIONS.ONX_IMPORT],
]) {
    test(`${name} import can exchange a trusted click for one bounded workflow grant`, async () => {
        const { actions } = create();
        const sender = peakbagger();
        const issued = actions.issue({ action, generation: 'map-1' }, sender);
        const begun = await actions.begin({
            action,
            generation: 'map-1',
            activationToken: token(issued),
        }, sender);
        assert.equal(begun.ok, true);
        assert.equal(await actions.consumeGrant({
            grantToken: grant(begun),
            generation: 'map-1',
        }, sender, action, { oneUse: true }), true);
        assert.equal(await actions.consumeGrant({
            grantToken: grant(begun),
            generation: 'map-1',
        }, sender, action, { oneUse: true }), false);
    });
}

test('unknown actions and malformed generations cannot mint authority', async () => {
    const { actions } = create();
    assert.deepEqual(actions.issue({ action: 'other', generation: '1' }, peakbagger()),
        { ok: false, reason: 'forbidden' });
    assert.deepEqual(actions.issue({ action: TrustedActions.ACTIONS.ASCENT_BACKUP, generation: 'bad generation' }, peakbagger()),
        { ok: false, reason: 'forbidden' });
    assert.deepEqual(actions.issue({ action: TrustedActions.ACTIONS.ASCENT_BACKUP, generation: '1' }, {
        tab: { id: 5 },
        url: 'https://evil.example/',
    }), { ok: false, reason: 'forbidden' });
});
