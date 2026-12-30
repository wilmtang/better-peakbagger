// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { readLayerSnapshot, readLayerStatus, readAttributionInset, readMapCenter } from '../../src/maps/map-layer-protocol.ts';

test('attribution clearance crossing worlds is a bounded viewport fraction', () => {
    assert.equal(readAttributionInset(0.25), 0.25);
    for (const value of [-1, 1.1, Infinity, NaN, '0.25', null]) assert.equal(readAttributionInset(value), 0);
});

test('a 3D map center is a real place or nothing', () => {
    assert.deepEqual(readMapCenter({ lat: 46.8, lng: -121.7, zoom: 9 }), { lat: 46.8, lng: -121.7 });
    for (const value of [null, {}, { lat: 91, lng: 0 }, { lat: '46', lng: 0 }, { lat: NaN, lng: 0 }]) assert.equal(readMapCenter(value), null);
});

test('provider cooldowns crossing the frame or handoff boundary are named, finite and short-lived', () => {
    const future = Date.now() + 120000;
    const raw = { bc: future, us: 'later', ab: Date.now() - 1, url: 'https://example.com', arbitrary: future };
    assert.deepEqual(readLayerSnapshot({ revision: 1, landCooldowns: raw })!.landCooldowns, { bc: future });
    assert.deepEqual(readLayerStatus({ id: 'land', providerCooldowns: raw })!.providerCooldowns, { bc: future });
    assert.deepEqual(readLayerStatus({ id: 'land', providerCooldowns: { bc: Date.now() + 172800000, us: Infinity } })!.providerCooldowns, {});
    assert.deepEqual(readLayerStatus({ id: 'sentinel', providerCooldowns: { bc: future } })!.providerCooldowns, {});
    assert.equal(readLayerStatus({ id: 'land', captureError: true })!.captureError, false);
    assert.equal(readLayerStatus({ id: 'sentinel', partial: true })!.partial, true);
    assert.equal(readLayerStatus({ id: 'snotel', partial: true })!.partial, false);
});


test('land type snapshots preserve empty choices and normalize only known types', () => {
    assert.deepEqual(readLayerSnapshot({ revision: 1, landTypes: ['USFS', 'BLM', 'BLM', 'private'] })!.landTypes, ['BLM', 'USFS']);
    assert.deepEqual(readLayerSnapshot({ revision: 1, landTypes: [] })!.landTypes, []);
    assert.deepEqual(readLayerSnapshot({ revision: 1, landTypes: 'BLM' })!.landTypes, []);
    assert.deepEqual(readLayerSnapshot({ revision: 1, carriers: ['vzw', 'att', 'att', 'https://evil.example'] })!.carriers, ['att', 'vzw']);
    assert.deepEqual(readLayerSnapshot({ revision: 1, carriers: [] })!.carriers, []);
    assert.deepEqual(readLayerSnapshot({ revision: 1 })!.carriers, [...Schema.MAP_CARRIER_IDS]);
    assert.ok(readLayerSnapshot({ revision: 1 })!.landTypes.includes('BLM'), 'legacy snapshots retain existing all-types behavior');
});

test('an overlay order crossing the frame boundary is whole or the default', () => {
    const order = ['sentinel', 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', 'slope', 'snow', 'land', 'avalanche'];
    assert.deepEqual(readLayerSnapshot({ revision: 1, order })!.order, order);
    for (const bad of [undefined, ['slope', 'slope'], ['javascript:1'], 'slope']) assert.deepEqual(readLayerSnapshot({ revision: 1, order: bad })!.order, ['strava', 'slope', 'snow', 'cell', 'land', 'avalanche', 'sentinel']);
});
