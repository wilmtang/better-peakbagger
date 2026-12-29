// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a zone looks, for both renderers. Leaflet and MapLibre only translate this.
import { dangerColor, type DangerLevel } from '../avalanche/forecast-core.ts';
import { FORECAST_PROVIDERS } from '../avalanche/forecast-providers.ts';
import type { ForecastShape } from '../avalanche/forecast-shapes.ts';
import { SLOPE_MIN_ZOOM } from './map-overlay-providers.ts';

export interface AvalancheView { visible: boolean; opacity: number; outlineOnly: boolean; }
export interface AvalancheRenderer { update(view: AvalancheView, shapes: readonly ForecastShape[]): void; dispose(): void; }
export interface AvalancheStyle { color: string; weight: number; opacity: number; fillColor: string; fillOpacity: number; }

export const AVALANCHE_CREDIT = `Avalanche forecasts: ${FORECAST_PROVIDERS.map(({ name, site }) => `<a href="${site}" target="_blank" rel="noopener noreferrer">${name}</a>`).join(', ')} and issuing centers`;
// Native zooms, one above MapLibre's.
export const AVALANCHE_FADE = Object.freeze({ start: 8, end: SLOPE_MIN_ZOOM, floor: .5 });
/** A regional rating recedes at the scales where terrain decisions are made. */
export function avalancheFade(zoom: number) {
    const { start, end, floor } = AVALANCHE_FADE;
    return zoom <= start ? 1 : zoom >= end ? floor : 1 - (1 - floor) * (zoom - start) / (end - start);
}

/** Slope shading owns the fill wherever it can draw, also while its tiles load
 *  or fail: some may still be showing, and the two color scales never mix. */
export const slopeOwnsFill = (slope: { enabled: boolean; opacity: number }, covered: boolean | undefined, zoom: number) =>
    slope.enabled && slope.opacity > 0 && covered !== false && Math.round(zoom) >= SLOPE_MIN_ZOOM;

export function avalancheStyle(level: DangerLevel, view: AvalancheView, zoom: number): AvalancheStyle {
    const color = dangerColor(level), opacity = view.opacity / 100;
    // Slope shading reuses yellow, orange and red for angles. Where it draws,
    // the rating moves to the outline instead of tinting those colors.
    if (view.outlineOnly) return { color, weight: 3, opacity: Math.min(1, .5 + opacity), fillColor: color, fillOpacity: 0 };
    // Near black disappears into a dark basemap, so the worst rating keeps a white
    // edge and its full fill.
    if (level === 5) return { color: '#ffffff', weight: 2, opacity: Math.min(.9, opacity * 2.5), fillColor: color, fillOpacity: opacity };
    return { color: '#33383d', weight: 1, opacity: Math.min(.8, opacity * 1.5), fillColor: color, fillOpacity: opacity * avalancheFade(zoom) * (level ? 1 : .5) };
}

/** The line under an outline. Only Extreme's near black needs one to stay
 *  visible on a dark map once its fill is gone. */
export function avalancheHalo(level: DangerLevel, view: AvalancheView): AvalancheStyle {
    return { color: '#ffffff', weight: 6, opacity: level === 5 && view.outlineOnly ? .9 : 0, fillColor: '#ffffff', fillOpacity: 0 };
}
