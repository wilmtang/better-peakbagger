// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AvalancheView } from '../maps/avalanche-style.ts';
import { forecastRating, type DangerLevel, type ForecastZone } from './forecast-core.ts';
import { FORECAST_LIMITS, FORECAST_PROVIDERS, readGeometry } from './forecast-providers.ts';

/** All a renderer needs. Names, links and times stay with the page that owns them. */
export interface ForecastShape { level: DangerLevel; polygons: ForecastZone['polygons']; }

/** The same array while nothing drawn has changed, so renderers can compare it. */
export function forecastShapes(zones: readonly ForecastZone[], now: number, previous: readonly ForecastShape[] = []): readonly ForecastShape[] {
    const next = zones.map((zone): ForecastShape => ({ level: forecastRating(zone, now).level, polygons: zone.polygons }));
    return next.length === previous.length && next.every(({ level, polygons }, i) => level === previous[i].level && polygons === previous[i].polygons) ? previous : next;
}

function readForecastShapes(value: unknown): ForecastShape[] | null {
    const providers = FORECAST_PROVIDERS.length;
    if (!Array.isArray(value) || value.length > FORECAST_LIMITS.zones * providers) return null;
    const budget = { vertices: FORECAST_LIMITS.vertices * providers };
    try {
        // Array.from visits the holes a cloned sparse array keeps, so they fail too.
        return Array.from(value as ({ level?: unknown; polygons?: unknown } | null)[], shape => {
            const level = shape?.level;
            if (typeof level !== 'number' || !Number.isInteger(level) || level < 0 || level > 5) throw new Error('Invalid danger level.');
            return { level: level as DangerLevel, polygons: readGeometry({ type: 'MultiPolygon', coordinates: shape!.polygons }, budget).polygons };
        });
    } catch { return null; }
}

/** What the page posts to the 3D frame. Shapes travel only when they changed;
 *  the bridge and the frame each check them, because page scripts can post here. */
export interface ForecastDrawing { view: AvalancheView; shapes?: readonly ForecastShape[]; }
export function readForecastDrawing(data: { view?: unknown; shapes?: unknown }): ForecastDrawing | null {
    const view = data.view as Partial<Record<keyof AvalancheView, unknown>> | null | undefined;
    if (!view || typeof view.opacity !== 'number' || !(view.opacity >= 0 && view.opacity <= 100)) return null;
    const drawing = { view: { visible: view.visible === true, opacity: view.opacity, outlineOnly: view.outlineOnly === true } };
    if (data.shapes === undefined) return drawing;
    const shapes = readForecastShapes(data.shapes);
    return shapes && { ...drawing, shapes };
}
