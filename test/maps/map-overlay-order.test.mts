// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_OVERLAY_ORDER, PINNED_OVERLAYS, customOverlayPane, isDefaultOverlayOrder, overlayPaneZ, readOverlayOrder, resolveOverlayOrder, stackLeafletPanes } from '../../src/maps/map-overlay-order.ts';
import { settingsSchema } from '../../src/settings/settings-schema.ts';
import { matchOverlay, overlayWords } from '../../src/maps/overlay-search.ts';

const A = 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', B = 'custom:1537a032-271c-4d11-9b8c-0edc566b47c1', C = 'custom:2537a032-271c-4d11-9b8c-0edc566b47c1';

test('an order is read whole or not at all', () => {
    assert.deepEqual(readOverlayOrder(['slope', A]), ['slope', A]);
    for (const bad of [null, 'slope', ['slope', 'slope'], ['wildfire'], ['snotel'], ['custom:x'], ['__proto__'], [1], Array(65).fill('slope')]) assert.equal(readOverlayOrder(bad), null, JSON.stringify(bad));
});
test('every overlay that is not pinned has a place in the order', () => {
    // An id missing here makes every order that names it unreadable, so nothing saves.
    assert.deepEqual([...DEFAULT_OVERLAY_ORDER, ...PINNED_OVERLAYS].sort(), [...settingsSchema.MAP_OVERLAY_IDS].sort());
    assert.deepEqual(readOverlayOrder([...DEFAULT_OVERLAY_ORDER].reverse()), [...DEFAULT_OVERLAY_ORDER].reverse());
});
test('custom layers go on top until arranged, and the library order then fills their places', () => {
    assert.deepEqual(resolveOverlayOrder(null, [A, B]), [A, B, ...DEFAULT_OVERLAY_ORDER]);
    const saved = ['strava', 'slope', A, 'snow', B, 'cell', 'land', 'avalanche', 'sentinel'];
    assert.deepEqual(resolveOverlayOrder(saved, [A, B]), saved);
    assert.deepEqual(resolveOverlayOrder(saved, [B, A]), ['strava', 'slope', B, 'snow', A, 'cell', 'land', 'avalanche', 'sentinel'], 'Settings swaps custom layers in place');
    assert.deepEqual(resolveOverlayOrder(saved, [A, B, C]), ['strava', 'slope', A, 'snow', B, C, 'cell', 'land', 'avalanche', 'sentinel'], 'a new layer joins the last custom layer');
    assert.deepEqual(resolveOverlayOrder(saved, [B]), ['strava', 'slope', 'snow', B, 'cell', 'land', 'avalanche', 'sentinel']);
    const partial = resolveOverlayOrder(['sentinel', 'slope'], []); assert.deepEqual([...partial].sort(), [...DEFAULT_OVERLAY_ORDER].sort(), 'an overlay added by an update still has a place');
});
test('the default order is recognized with any custom layers above it', () => {
    assert.equal(isDefaultOverlayOrder([B, A, ...DEFAULT_OVERLAY_ORDER]), true);
    assert.equal(isDefaultOverlayOrder(['strava', 'slope', A, 'snow', 'cell', 'land', 'avalanche', 'sentinel']), false);
});
test('a higher row draws in a higher pane, always below wildfires and vector lines', () => {
    const order = [A, ...DEFAULT_OVERLAY_ORDER], heights = order.map(id => overlayPaneZ(order, id));
    assert.deepEqual(heights, [...heights].sort((a, b) => b - a)); assert.equal(new Set(heights).size, order.length);
    const full = [...Array.from({ length: 20 }, (_, i) => `custom:${String(i).padStart(36, '0')}`), ...DEFAULT_OVERLAY_ORDER];
    assert.ok(overlayPaneZ(full, full[0]) < 350); assert.ok(overlayPaneZ(full, 'sentinel') > 201);
});
test('a new order restacks the panes that exist and leaves the others to be made', () => {
    const names = [customOverlayPane(A), customOverlayPane(B), 'bpb-overlay-slope', 'bpb-avalanche', 'bpb-overlay-sentinel'];
    const panes = new Map(names.map(name => [name, { style: { zIndex: '' } }]));
    const map = { getPane: (name: string) => panes.get(name) as unknown as HTMLElement | undefined };
    const topFirst = () => [...names].sort((a, b) => Number(panes.get(b)!.style.zIndex) - Number(panes.get(a)!.style.zIndex));
    stackLeafletPanes(map, ['slope', A, 'snow', 'avalanche', B, 'land', 'sentinel']);
    assert.deepEqual(topFirst(), ['bpb-overlay-slope', customOverlayPane(A), 'bpb-avalanche', customOverlayPane(B), 'bpb-overlay-sentinel']);
    stackLeafletPanes(map, [B, 'sentinel', 'slope', 'snow', 'land', 'avalanche', A]);
    assert.deepEqual(topFirst(), [customOverlayPane(B), 'bpb-overlay-sentinel', 'bpb-overlay-slope', 'bpb-avalanche', customOverlayPane(A)]);
});
test('search matches names anywhere and contents from the start of a word', () => {
    const land = overlayWords('land', { landTypes: ['BLM'] });
    assert.deepEqual(matchOverlay('Public lands', land, '  LANDS '), {});
    assert.deepEqual(matchOverlay('Public lands', land, 'blm'), { word: { text: 'BLM' } });
    assert.deepEqual(matchOverlay('Public lands', land, 'forest'), { word: { text: 'Forest Service', off: true } }, 'a land type that is off says so');
    const cell = overlayWords('cell', { carriers: ['att'] });
    assert.deepEqual(matchOverlay('Cell coverage', cell, 'at&t'), { word: { text: 'AT&T' } });
    assert.deepEqual(matchOverlay('Cell coverage', cell, 'verizon'), { word: { text: 'Verizon', off: true } });
    const strava = overlayWords('strava', { stravaSports: ['run', 'sport_NordicSki'] });
    assert.deepEqual(matchOverlay('Strava heatmap', strava, 'hike'), { word: { text: 'Hike' } }, 'a whole group turns its sports on');
    assert.deepEqual(matchOverlay('Strava heatmap', strava, 'winter'), { word: { text: 'Winter' } });
    assert.deepEqual(matchOverlay('Strava heatmap', strava, 'snowshoe'), { word: { text: 'Snowshoe', off: true } });
    assert.equal(matchOverlay('Snow depth', overlayWords('snow'), 'pack'), null, 'not from the middle of a content word');
    assert.deepEqual(matchOverlay('Sentinel-2', overlayWords('sentinel'), 'sat'), { word: { text: 'Satellite' } });
    assert.deepEqual(matchOverlay('Forêt', [], 'foret'), {}); assert.equal(matchOverlay('Topo', overlayWords(A), 'snow'), null);
    assert.deepEqual(matchOverlay('Topo', [], '   '), {});
});
