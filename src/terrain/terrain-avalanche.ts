// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AddLayerObject, ExpressionSpecification, GeoJSONSource, GeoJSONSourceSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type { DangerLevel } from '../avalanche/forecast-core.ts';
import type { ForecastShape } from '../avalanche/forecast-shapes.ts';
import { AVALANCHE_CREDIT, AVALANCHE_FADE, avalancheHalo, avalancheStyle, type AvalancheRenderer, type AvalancheStyle, type AvalancheView } from '../maps/avalanche-style.ts';
import { overlayBefore } from '../maps/maplibre-overlay-order.ts';

const SOURCE = 'bpb-avalanche', FILL = 'bpb-avalanche-fill', HALO = 'bpb-avalanche-halo', OUTLINE = 'bpb-avalanche-outline';
const RATED: readonly DangerLevel[] = [1, 2, 3, 4, 5];

function paints(view: AvalancheView): Record<string, Record<string, ExpressionSpecification | string | number>> {
    const byLevel = (field: keyof AvalancheStyle, zoom: number = AVALANCHE_FADE.start) => ['match', ['get', 'level'],
        ...RATED.flatMap(level => [level, avalancheStyle(level, view, zoom)[field]]), avalancheStyle(0, view, zoom)[field]] as unknown as ExpressionSpecification;
    const { start, end } = AVALANCHE_FADE;
    return {
        // The fade is linear in between, so its two ends describe all of it.
        [FILL]: { 'fill-color': byLevel('fillColor'), 'fill-opacity': ['interpolate', ['linear'], ['zoom'], start - 1, byLevel('fillOpacity', start), end - 1, byLevel('fillOpacity', end)] },
        [HALO]: { 'line-color': '#ffffff', 'line-width': avalancheHalo(5, view).weight, 'line-opacity': ['match', ['get', 'level'], 5, avalancheHalo(5, view).opacity, 0] },
        [OUTLINE]: { 'line-color': byLevel('color'), 'line-width': byLevel('weight'), 'line-opacity': byLevel('opacity') },
    };
}

// Fill and line layers drape over 3D terrain. Clicks are the page's: it holds
// the names and links, and answers from the same zones.
export function createTerrainAvalanche({ map, anchor, overlayOrder }: { map: MapLibreMap; anchor(): string | undefined; overlayOrder(): readonly string[] }): AvalancheRenderer {
    let drawn: readonly ForecastShape[] | null = null, styled = '';
    const dispose = () => {
        for (const id of [OUTLINE, HALO, FILL]) if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
        drawn = null; styled = '';
    };
    return {
        update(view, shapes) {
            if (!view.visible || view.opacity === 0 || !shapes.length) { if (drawn) dispose(); return; }
            if (shapes !== drawn) {
                const data: GeoJSONSourceSpecification['data'] = { type: 'FeatureCollection', features: shapes.map(({ level, polygons }) => ({ type: 'Feature',
                    properties: { level }, geometry: { type: 'MultiPolygon', coordinates: polygons } })) };
                const source = map.getSource<GeoJSONSource>(SOURCE);
                if (source) source.setData(data); else map.addSource(SOURCE, { type: 'geojson', data, attribution: AVALANCHE_CREDIT });
                drawn = shapes;
            }
            const key = JSON.stringify(view);
            if (key === styled) return;
            styled = key;
            for (const [id, paint] of Object.entries(paints(view))) {
                if (map.getLayer(id)) for (const [name, value] of Object.entries(paint)) map.setPaintProperty(id, name as 'line-width', value as number);
                else map.addLayer({ id, source: SOURCE, type: id === FILL ? 'fill' : 'line', paint } as AddLayerObject, overlayBefore(map.getLayersOrder(), id, anchor(), overlayOrder()));
            }
        },
        dispose,
    };
}
