// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { canadianBodies, DAY } from '../helpers/avalanche-fixture.mts';
import { FORECAST_PROVIDERS } from '../../src/avalanche/forecast-providers.ts';
import { forecastShapes } from '../../src/avalanche/forecast-shapes.ts';
import { createLeafletAvalanche, type AvalancheMap } from '../../src/maps/avalanche-leaflet.ts';
import { avalancheFade, avalancheHalo, avalancheStyle, slopeOwnsFill } from '../../src/maps/avalanche-style.ts';

const start = Date.parse('2026-12-29T06:00:00Z');
const read = () => { return FORECAST_PROVIDERS[0].read(canadianBodies([{ id: 'a', title: 'A', box: [-124, 49, -122, 51] }, { id: 'b', title: 'B', box: [-120, 49, -118, 51], ratings: ['norating', 'norating', 'norating'] }], start)); };
const source = read(), shapes = () => forecastShapes(read(), start), zones = forecastShapes(source, start), view = { visible: true, opacity: 40, outlineOnly: false };
function setup() {
    const panes = new Map<string, HTMLElement>(), credits: string[] = [], shown = new Set<unknown>();
    const drawn: { data: { features: { properties: { index: number; halo: boolean }; geometry: { coordinates: number[][][][] } }[] }; options: Record<string, unknown>; restyled: number }[] = [];
    const env = { zoom: 6, lng: -121, panes, credits, shown, drawn };
    const map = { attributionControl: { addAttribution: (text: string) => credits.push(text), removeAttribution: () => credits.pop() },
        getPane: (name: string) => panes.get(name), createPane(name: string) { const pane = { style: {} } as HTMLElement; panes.set(name, pane); return pane; },
        removeLayer(layer: { fire(type: string): void }) { shown.delete(layer); layer.fire('remove'); }, hasLayer: (layer: unknown) => shown.has(layer), getZoom: () => env.zoom, getCenter: () => ({ lng: env.lng }) };
    const L = { geoJSON(data: never, options: Record<string, unknown>) {
        const events = new Map<string, () => void>(), record = { data, options, restyled: 0 }; drawn.push(record);
        return { fire: (type: string) => events.get(type)?.(), on(type: string, listener: () => void) { events.set(type, listener); }, addTo() { shown.add(this); events.get('add')?.(); }, setStyle() { record.restyled++; } };
    } };
    return { ...env, env, layer: createLeafletAvalanche({ L: L as never, map: map as unknown as AvalancheMap }) };
}
test('Extreme keeps a light edge and its full fill at every zoom', () => {
    const shaded = { visible: true, opacity: 40, outlineOnly: false };
    for (const zoom of [6, 14]) assert.deepEqual(avalancheStyle(5, shaded, zoom), { color: '#ffffff', weight: 2, opacity: .9, fillColor: '#231f20', fillOpacity: .4 });
});
test('fill recedes toward terrain scales and never disappears', () => {
    assert.equal(avalancheFade(4), 1); assert.equal(avalancheFade(8), 1); assert.ok(Math.abs(avalancheFade(9.5) - .75) < 1e-9); assert.equal(avalancheFade(11), .5); assert.equal(avalancheFade(16), .5);
});
test('ratings color the fill; unrated is half strength; slope shading moves the rating to the outline', () => {
    const rated = avalancheStyle(3, view, 6), unrated = avalancheStyle(0, view, 6), outline = avalancheStyle(3, { ...view, outlineOnly: true }, 12);
    assert.equal(rated.fillColor, '#ff9933'); assert.equal(rated.fillOpacity, .4); assert.equal(unrated.fillColor, '#888888'); assert.equal(unrated.fillOpacity, .2);
    assert.equal(outline.fillOpacity, 0); assert.equal(outline.color, '#ff9933'); assert.equal(outline.weight, 3);
    // Near black needs an edge once its fill is gone, and only then.
    assert.deepEqual([avalancheHalo(5, { ...view, outlineOnly: true }).opacity, avalancheHalo(5, view).opacity, avalancheHalo(4, { ...view, outlineOnly: true }).opacity], [.9, 0, 0]);
    const slope = { enabled: true, opacity: 60 };
    assert.deepEqual([slopeOwnsFill(slope, true, 10.5), slopeOwnsFill(slope, undefined, 14), slopeOwnsFill(slope, true, 10.4), slopeOwnsFill(slope, false, 14), slopeOwnsFill({ ...slope, opacity: 0 }, true, 14), slopeOwnsFill({ ...slope, enabled: false }, true, 14)], [true, true, false, false, false, false]);
});
test('an Extreme outline gets a light line under it, only while its fill is gone', () => {
    const { layer, drawn } = setup(), at = (level: 0 | 3 | 5) => [{ ...zones[0], level }, zones[1]], outlined = { ...view, outlineOnly: true };
    const parts = () => drawn.at(-1)!.data.features.map(({ properties }) => [properties.index, properties.halo]);
    const styled = (index: number) => (drawn.at(-1)!.options.style as (feature: object) => { color: string; weight: number; opacity: number })(drawn.at(-1)!.data.features[index]);
    layer.update(outlined, at(3)); assert.deepEqual(parts(), [[0, false], [1, false]]);
    layer.update(outlined, at(5)); assert.equal(drawn.length, 2); assert.deepEqual(parts(), [[0, true], [0, false], [1, false]], 'the light line lies below');
    assert.deepEqual(styled(0), avalancheHalo(5, outlined)); assert.equal(styled(1).color, '#231f20'); assert.ok(styled(0).weight > styled(1).weight);
    layer.update(view, at(5)); assert.equal(drawn.length, 2, 'a mode change restyles'); assert.equal(drawn[1].restyled, 1);
    layer.update(view, at(0)); assert.deepEqual(parts(), [[0, false], [1, false]]);
});
test('zones draw below land and slope, ignore pointers, and carry a credit only while shown', () => {
    const { layer, drawn, panes, credits, shown } = setup();
    layer.update({ ...view, visible: false }, zones); assert.equal(drawn.length, 0);
    layer.update(view, zones); assert.equal(drawn.length, 1); assert.equal(drawn[0].options.interactive, false);
    assert.match(panes.get('bpb-avalanche')!.style.cssText, /z-index:251;pointer-events:none/); assert.match(credits.join(), /Avalanche Canada<\/a>, .*Avalanche\.org<\/a>/); assert.equal(credits.join().match(/target="_blank" rel="noopener noreferrer"/g)!.length, 2, 'a credit never replaces the 3D frame');
    layer.update({ ...view, opacity: 0 }, zones); assert.equal(shown.size, 0); assert.equal(credits.length, 0);
});
test('opacity, zoom and expiry restyle in place; new data and another world redraw once', () => {
    const { layer, drawn, env, shown } = setup(), dim = { ...view, opacity: 70 }; layer.update(view, zones);
    layer.update(dim, zones); assert.equal(drawn[0].restyled, 1);
    env.zoom = 10; layer.update(dim, zones); layer.update(dim, zones); assert.equal(drawn[0].restyled, 2, 'an unchanged view restyles nothing');
    const later = forecastShapes(source, start + DAY, zones); assert.deepEqual(later.map(({ level }) => level), [0, 0], 'an expired rating loses its color');
    layer.update(dim, later); assert.equal(drawn[0].restyled, 3); assert.equal(drawn.length, 1);
    env.lng = -481; layer.update(dim, zones); assert.equal(drawn.length, 2); assert.equal(drawn[1].data.features[0].geometry.coordinates[0][0][0][0], -484);
    layer.update(view, shapes()); assert.equal(drawn.length, 3); assert.equal(shown.size, 1);
    layer.dispose(); assert.equal(shown.size, 0);
});
