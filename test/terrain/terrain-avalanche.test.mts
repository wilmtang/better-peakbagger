// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createExpression, latest, type StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { box } from '../helpers/avalanche-fixture.mts';
import type { DangerLevel } from '../../src/avalanche/forecast-core.ts';
import type { ForecastShape } from '../../src/avalanche/forecast-shapes.ts';
import { avalancheHalo, avalancheStyle } from '../../src/maps/avalanche-style.ts';
import { createTerrainAvalanche } from '../../src/terrain/terrain-avalanche.ts';

const view = { visible: true, opacity: 40, outlineOnly: false }, LEVELS: DangerLevel[] = [0, 1, 2, 3, 4, 5];
const shapes = LEVELS.map((level): ForecastShape => ({ level, polygons: [[box(-122 + level, 46, -121 + level, 47) as [number, number][]]] }));
function setup() {
    const order = ['basemap', 'bpb-route-main'], paint = new Map<string, Record<string, unknown>>(), sources = new Map<string, { data: { features: { properties: object }[] }; attribution: string }>();
    const counts = { data: 0, paint: 0 };
    const map = { getLayersOrder: () => [...order], getLayer: (id: string) => paint.get(id), getSource: (id: string) => sources.get(id),
        addSource(id: string, source: { data: never; attribution: string }) { sources.set(id, { ...source, setData(data: never) { counts.data++; (this as { data: unknown }).data = data; } } as never); },
        addLayer(layer: { id: string; paint: Record<string, unknown> }, before: string) { order.splice(order.indexOf(before), 0, layer.id); paint.set(layer.id, { ...layer.paint }); },
        setPaintProperty(id: string, name: string, value: unknown) { counts.paint++; paint.get(id)![name] = value; },
        removeLayer(id: string) { order.splice(order.indexOf(id), 1); paint.delete(id); }, removeSource(id: string) { assert.equal(paint.size, 0, 'layers go before their source'); sources.delete(id); } };
    const layer = createTerrainAvalanche({ map: map as unknown as MapLibreMap, anchor: () => 'bpb-route-main', overlayOrder: () => ['slope', 'snow', 'land', 'avalanche', 'sentinel'] });
    const read = (id: string, type: 'fill' | 'line', name: string, level: number, nativeZoom: number) => {
        const spec = (latest as unknown as Record<string, Record<string, StylePropertySpecification>>)[`paint_${type}`][name];
        const result = createExpression(paint.get(id)![name], name, spec); assert.equal(result.result, 'success', JSON.stringify(result.value));
        return (result.value as { evaluate(globals: object, feature: object): unknown }).evaluate({ zoom: nativeZoom - 1 }, { type: 3, properties: { level } });
    };
    return { layer, order, sources, counts, read };
}
const hex = (color: unknown) => { const { r, g, b } = color as Record<'r' | 'g' | 'b', number>; return `#${[r, g, b].map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('')}`; };

test('MapLibre paints every rating as Leaflet does, at every zoom', () => {
    for (const outlineOnly of [false, true]) {
        const { layer, read } = setup(), shown = { ...view, outlineOnly }; layer.update(shown, shapes);
        for (const level of LEVELS) for (const zoom of [5, 8, 9.5, 10.25, 11, 15]) {
            const want = avalancheStyle(level, shown, zoom), close = (value: unknown, expected: number, what: string) => assert.ok(Math.abs(Number(value) - expected) < 1e-9, `${what} at ${level}/${zoom}: ${value as string} vs ${expected}`);
            assert.equal(hex(read('bpb-avalanche-fill', 'fill', 'fill-color', level, zoom)), want.fillColor); close(read('bpb-avalanche-fill', 'fill', 'fill-opacity', level, zoom), want.fillOpacity, 'fill');
            assert.equal(hex(read('bpb-avalanche-outline', 'line', 'line-color', level, zoom)), want.color); close(read('bpb-avalanche-outline', 'line', 'line-opacity', level, zoom), want.opacity, 'line'); close(read('bpb-avalanche-outline', 'line', 'line-width', level, zoom), want.weight, 'width');
            const halo = avalancheHalo(level, shown); close(read('bpb-avalanche-halo', 'line', 'line-opacity', level, zoom), halo.opacity, 'halo');
            if (halo.opacity) { close(read('bpb-avalanche-halo', 'line', 'line-width', level, zoom), halo.weight, 'halo width'); assert.equal(hex(read('bpb-avalanche-halo', 'line', 'line-color', level, zoom)), halo.color); }
        }
    }
});
test('zones sit under the route, restyle in place and reload only for new boundaries', () => {
    const { layer, order, sources, counts } = setup();
    layer.update({ ...view, visible: false }, shapes); layer.update(view, []); assert.equal(sources.size, 0, 'nothing to show adds nothing');
    layer.update(view, shapes); assert.deepEqual(order, ['basemap', 'bpb-avalanche-fill', 'bpb-avalanche-halo', 'bpb-avalanche-outline', 'bpb-route-main']);
    const [source] = sources.values(); assert.match(source.attribution, /Avalanche Canada.*Avalanche\.org/); assert.deepEqual(source.data.features.map(({ properties }) => properties), LEVELS.map(level => ({ level })));
    layer.update({ ...view }, shapes); assert.deepEqual(counts, { data: 0, paint: 0 }, 'an unchanged view does nothing');
    layer.update({ ...view, opacity: 70 }, shapes); assert.equal(counts.data, 0); assert.ok(counts.paint > 0);
    layer.update({ ...view, opacity: 70 }, shapes.slice(1)); assert.equal(counts.data, 1);
    layer.update({ ...view, opacity: 0 }, shapes); assert.equal(sources.size, 0); assert.deepEqual(order, ['basemap', 'bpb-route-main']);
    layer.update(view, shapes); assert.equal(order.length, 5); layer.dispose(); layer.dispose(); assert.equal(sources.size, 0);
});
