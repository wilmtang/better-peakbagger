// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { dangerColor, forecastRating, type ForecastZone } from '../avalanche/forecast-core.ts';
import { FORECAST_PROVIDERS } from '../avalanche/forecast-providers.ts';
import { creditLeafletLayer, type CreditedMap } from './leaflet-credit.ts';
import { SLOPE_MIN_ZOOM } from './map-overlay-providers.ts';

interface PathStyle { color: string; weight: number; opacity: number; fillColor: string; fillOpacity: number; }
interface ZoneGroup {
    addTo(map: unknown): unknown; setStyle(style: (feature: { properties: { index: number } }) => PathStyle): unknown;
    on(type: 'add' | 'remove', listener: () => void): unknown;
}
export interface AvalancheLeaflet { geoJSON(data: unknown, options: Record<string, unknown>): ZoneGroup; }
export interface AvalancheMap extends CreditedMap {
    getPane(name: string): HTMLElement | undefined; createPane(name: string): HTMLElement; removeLayer(layer: unknown): unknown;
    hasLayer?(layer: unknown): boolean; getZoom(): number; getCenter(): { lng: number };
}
export interface AvalancheView { visible: boolean; opacity: number; outlineOnly: boolean; }

const CREDIT = `Avalanche forecasts: ${FORECAST_PROVIDERS.map(({ name, site }) => `<a href="${site}">${name}</a>`).join(', ')} and issuing centers`;
const FADE_START = 8, FADE_END = SLOPE_MIN_ZOOM, FADE_FLOOR = .5;
/** A regional rating recedes at the scales where terrain decisions are made. */
export const avalancheFade = (zoom: number) => zoom <= FADE_START ? 1 : zoom >= FADE_END ? FADE_FLOOR
    : 1 - (1 - FADE_FLOOR) * (zoom - FADE_START) / (FADE_END - FADE_START);

export function avalancheStyle(zone: ForecastZone, view: AvalancheView, zoom: number, now: number): PathStyle {
    const { level } = forecastRating(zone, now), color = dangerColor(level), opacity = view.opacity / 100;
    // Slope shading reuses yellow, orange and red for angles. Where it draws,
    // the rating moves to the outline instead of tinting those colors.
    if (view.outlineOnly) return { color, weight: 3, opacity: Math.min(1, .5 + opacity), fillColor: color, fillOpacity: 0 };
    // Near black disappears into a dark basemap, so the worst rating keeps a white
    // edge and its full fill.
    if (level === 5) return { color: '#ffffff', weight: 2, opacity: Math.min(.9, opacity * 2.5), fillColor: color, fillOpacity: opacity };
    return { color: '#33383d', weight: 1, opacity: Math.min(.8, opacity * 1.5), fillColor: color, fillOpacity: opacity * avalancheFade(zoom) * (level ? 1 : .5) };
}

// Takes no pointer events: native clicks, drags and right-clicks pass through.
export function createLeafletAvalanche({ L, map, now = Date.now }: { L: AvalancheLeaflet; map: AvalancheMap; now?: () => number }) {
    const pane = 'bpb-avalanche';
    let group: ZoneGroup | null = null, drawn: readonly ForecastZone[] = [], shift = 0, styled = '';
    let zones: readonly ForecastZone[] = [], view: AvalancheView = { visible: false, opacity: 0, outlineOnly: false };
    const remove = () => { if (group) map.removeLayer(group); group = null; drawn = []; styled = ''; };
    const paint = () => {
        if (!view.visible || view.opacity === 0 || !zones.length) { remove(); return; }
        if (group && map.hasLayer && !map.hasLayer(group)) remove();
        const at = now(), zoom = map.getZoom(), styles = zones.map(zone => avalancheStyle(zone, view, zoom, at));
        // Leaflet lets the map pan into repeated worlds; draw in the visible one.
        const world = 360 * Math.round((map.getCenter().lng + 100) / 360);
        const style = (feature: { properties: { index: number } }) => styles[feature.properties.index];
        const key = JSON.stringify(styles);
        const same = drawn.length === zones.length && drawn.every((zone, i) => zone === zones[i]);
        if (group && same && world === shift) { if (key !== styled) { group.setStyle(style); styled = key; } return; }
        if (!map.getPane(pane)) { map.createPane(pane); map.getPane(pane)!.style.cssText = 'z-index:255;pointer-events:none'; }
        const next = L.geoJSON({ type: 'FeatureCollection', features: zones.map((zone, index) => ({ type: 'Feature', properties: { index },
            geometry: { type: 'MultiPolygon', coordinates: world ? zone.polygons.map(polygon => polygon.map(ring => ring.map(([lon, lat]) => [lon + world, lat]))) : zone.polygons } })) },
        { pane, interactive: false, bubblingMouseEvents: false, style, bpbOverlay: true });
        creditLeafletLayer(next, map, CREDIT);
        next.addTo(map); remove(); group = next; drawn = zones; shift = world; styled = key;
    };
    return {
        /** The layer owner calls this after every move, so zoom, world copy and
         *  outline mode always come from one view of the map. */
        update(nextView: AvalancheView, nextZones: readonly ForecastZone[]) { view = nextView; zones = nextZones; paint(); },
        dispose: remove,
    };
}
