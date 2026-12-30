// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ForecastShape } from '../avalanche/forecast-shapes.ts';
import { AVALANCHE_CREDIT, avalancheHalo, avalancheStyle, type AvalancheRenderer, type AvalancheStyle, type AvalancheView } from './avalanche-style.ts';
import { DEFAULT_OVERLAY_ORDER, overlayPaneZ } from './map-overlay-order.ts';
import { creditLeafletLayer, type CreditedMap } from './leaflet-credit.ts';

interface ZoneProperties { index: number; halo: boolean; }
interface ZoneGroup {
    addTo(map: unknown): unknown; setStyle(style: (feature: { properties: ZoneProperties }) => AvalancheStyle): unknown;
    on(type: 'add' | 'remove', listener: () => void): unknown;
}
export interface AvalancheLeaflet { geoJSON(data: unknown, options: Record<string, unknown>): ZoneGroup; }
export interface AvalancheMap extends CreditedMap {
    getPane(name: string): HTMLElement | undefined; createPane(name: string): HTMLElement; removeLayer(layer: unknown): unknown;
    hasLayer?(layer: unknown): boolean; getZoom(): number; getCenter(): { lng: number };
}

// Takes no pointer events: native clicks, drags and right-clicks pass through.
export function createLeafletAvalanche({ L, map, overlayOrder = () => DEFAULT_OVERLAY_ORDER }: { L: AvalancheLeaflet; map: AvalancheMap; overlayOrder?: () => readonly string[] }): AvalancheRenderer {
    const pane = 'bpb-avalanche';
    let group: ZoneGroup | null = null, drawn: readonly ForecastShape[] = [], shift = 0, styled = '';
    let zones: readonly ForecastShape[] = [], view: AvalancheView = { visible: false, opacity: 0, outlineOnly: false };
    const remove = () => { if (group) map.removeLayer(group); group = null; drawn = []; styled = ''; };
    const paint = () => {
        if (!view.visible || view.opacity === 0 || !zones.length) { remove(); return; }
        if (group && map.hasLayer && !map.hasLayer(group)) remove();
        const zoom = map.getZoom(), styles = zones.map(({ level }) => avalancheStyle(level, view, zoom)), halos = zones.map(({ level }) => avalancheHalo(level, view));
        // Leaflet lets the map pan into repeated worlds; draw in the visible one.
        const world = 360 * Math.round((map.getCenter().lng + 100) / 360);
        const style = ({ properties: { index, halo } }: { properties: ZoneProperties }) => (halo ? halos : styles)[index];
        const key = JSON.stringify([styles, halos]), extreme = (zone: ForecastShape) => zone.level === 5;
        const same = drawn.length === zones.length && drawn.every((zone, i) => zone.polygons === zones[i].polygons && extreme(zone) === extreme(zones[i]));
        if (group && same && world === shift) { if (key !== styled) { group.setStyle(style); styled = key; } return; }
        if (!map.getPane(pane)) { map.createPane(pane); map.getPane(pane)!.style.cssText = `z-index:${overlayPaneZ(overlayOrder(), 'avalanche')};pointer-events:none`; }
        const feature = (zone: ForecastShape, index: number, halo: boolean) => ({ type: 'Feature', properties: { index, halo },
            geometry: { type: 'MultiPolygon', coordinates: world ? zone.polygons.map(polygon => polygon.map(ring => ring.map(([lon, lat]) => [lon + world, lat]))) : zone.polygons } });
        const next = L.geoJSON({ type: 'FeatureCollection', features: [...zones.flatMap((zone, index) => extreme(zone) ? [feature(zone, index, true)] : []), ...zones.map((zone, index) => feature(zone, index, false))] },
            { pane, interactive: false, bubblingMouseEvents: false, style, bpbOverlay: true });
        creditLeafletLayer(next, map, AVALANCHE_CREDIT);
        next.addTo(map); remove(); group = next; drawn = zones; shift = world; styled = key;
    };
    return {
        /** The layer owner calls this after every move, so zoom, world copy and
         *  outline mode always come from one view of the map. */
        update(nextView, nextZones) { view = nextView; zones = nextZones; paint(); },
        dispose: remove,
    };
}
