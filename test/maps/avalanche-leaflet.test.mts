// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { canadianBodies, DAY } from '../helpers/avalanche-fixture.mts';
import { FORECAST_PROVIDERS } from '../../src/avalanche/forecast-providers.ts';
import { avalancheFade, avalancheStyle, createLeafletAvalanche, type AvalancheMap } from '../../src/maps/avalanche-leaflet.ts';

const start = Date.parse('2026-12-29T06:00:00Z');
const read = () => { return FORECAST_PROVIDERS[0].read(canadianBodies([{ id: 'a', title: 'A', box: [-124, 49, -122, 51] }, { id: 'b', title: 'B', box: [-120, 49, -118, 51], ratings: ['norating', 'norating', 'norating'] }], start)); };
const zones = read(), view = { visible: true, opacity: 40, outlineOnly: false };
function setup() {
    const panes = new Map<string, HTMLElement>(), credits: string[] = [], shown = new Set<unknown>();
    const drawn: { data: { features: { geometry: { coordinates: number[][][][] } }[] }; options: Record<string, unknown>; restyled: number }[] = [];
    const env = { zoom: 6, lng: -121, now: start, panes, credits, shown, drawn };
    const map = { attributionControl: { addAttribution: (text: string) => credits.push(text), removeAttribution: () => credits.pop() },
        getPane: (name: string) => panes.get(name), createPane(name: string) { const pane = { style: {} } as HTMLElement; panes.set(name, pane); return pane; },
        removeLayer(layer: { fire(type: string): void }) { shown.delete(layer); layer.fire('remove'); }, hasLayer: (layer: unknown) => shown.has(layer), getZoom: () => env.zoom, getCenter: () => ({ lng: env.lng }) };
    const L = { geoJSON(data: never, options: Record<string, unknown>) {
        const events = new Map<string, () => void>(), record = { data, options, restyled: 0 }; drawn.push(record);
        return { fire: (type: string) => events.get(type)?.(), on(type: string, listener: () => void) { events.set(type, listener); }, addTo() { shown.add(this); events.get('add')?.(); }, setStyle() { record.restyled++; } };
    } };
    return { ...env, env, layer: createLeafletAvalanche({ L: L as never, map: map as unknown as AvalancheMap, now: () => env.now }) };
}
test('Extreme keeps a light edge and its full fill at every zoom', () => {
    const shaded = { visible: true, opacity: 40, outlineOnly: false }, [zone] = FORECAST_PROVIDERS[0].read(canadianBodies([{ id: 'x', title: 'X', box: [-124, 49, -122, 51], ratings: ['extreme'] }], start));
    for (const zoom of [6, 14]) assert.deepEqual(avalancheStyle(zone, shaded, zoom, start), { color: '#ffffff', weight: 2, opacity: .9, fillColor: '#231f20', fillOpacity: .4 });
});
test('fill recedes toward terrain scales and never disappears', () => {
    assert.equal(avalancheFade(4), 1); assert.equal(avalancheFade(8), 1); assert.ok(Math.abs(avalancheFade(9.5) - .75) < 1e-9); assert.equal(avalancheFade(11), .5); assert.equal(avalancheFade(16), .5);
});
test('ratings color the fill; unrated is half strength; slope shading moves the rating to the outline', () => {
    const rated = avalancheStyle(zones[0], view, 6, start), unrated = avalancheStyle(zones[1], view, 6, start), outline = avalancheStyle(zones[0], { ...view, outlineOnly: true }, 12, start);
    assert.equal(rated.fillColor, '#ff9933'); assert.equal(rated.fillOpacity, .4); assert.equal(unrated.fillColor, '#888888'); assert.equal(unrated.fillOpacity, .2);
    assert.equal(outline.fillOpacity, 0); assert.equal(outline.color, '#ff9933'); assert.equal(outline.weight, 3);
    assert.equal(avalancheStyle(zones[0], view, 6, start + DAY).fillColor, '#888888', 'an expired rating loses its color');
});
test('zones draw below land and slope, ignore pointers, and carry a credit only while shown', () => {
    const { layer, drawn, panes, credits, shown } = setup();
    layer.update({ ...view, visible: false }, zones); assert.equal(drawn.length, 0);
    layer.update(view, zones); assert.equal(drawn.length, 1); assert.equal(drawn[0].options.interactive, false);
    assert.match(panes.get('bpb-avalanche')!.style.cssText, /z-index:255;pointer-events:none/); assert.match(credits.join(), /Avalanche Canada<\/a>, .*Avalanche\.org<\/a>/);
    layer.update({ ...view, opacity: 0 }, zones); assert.equal(shown.size, 0); assert.equal(credits.length, 0);
});
test('opacity, zoom and expiry restyle in place; new data and another world redraw once', () => {
    const { layer, drawn, env, shown } = setup(), dim = { ...view, opacity: 70 }; layer.update(view, zones);
    layer.update(dim, zones); assert.equal(drawn[0].restyled, 1);
    env.zoom = 10; layer.update(dim, zones); layer.update(dim, zones); assert.equal(drawn[0].restyled, 2, 'an unchanged view restyles nothing');
    env.now += DAY; layer.update(dim, zones); assert.equal(drawn[0].restyled, 3); assert.equal(drawn.length, 1);
    env.lng = -481; layer.update(dim, zones); assert.equal(drawn.length, 2); assert.equal(drawn[1].data.features[0].geometry.coordinates[0][0][0][0], -484);
    layer.update(view, read()); assert.equal(drawn.length, 3); assert.equal(shown.size, 1);
    layer.dispose(); assert.equal(shown.size, 0);
});
