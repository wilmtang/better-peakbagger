// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// One forecast layer per map owner: Peakbagger's maps in 2D or 3D, and the
// standalone map. Zones, row, legend and links all read the same session here,
// so no two of them can describe different forecasts.
import type { AvalancheLookup, LayerStatus } from '../maps/map-layer-inspection.ts';
import type { AvalancheView } from '../maps/avalanche-style.ts';
import type { MapSummit } from '../maps/map-summit.ts';
import { DANGER_SCALE } from './forecast-core.ts';
import type { ForecastCountry } from './forecast-coverage.ts';
import { FORECAST_PROVIDERS } from './forecast-providers.ts';
import { forecastReading, forecastStatus, placeAreas, pointBounds, type ForecastPlace } from './forecast-reading.ts';
import { createForecastSession } from './forecast-session.ts';
import { forecastShapes, type ForecastShape } from './forecast-shapes.ts';

const LEGEND: LayerStatus = Object.freeze({
    legendEntries: DANGER_SCALE.map(({ level, label, color }) => ({ label: level ? label : 'No rating or expired', color })),
    legendLinks: FORECAST_PROVIDERS.map(({ name, site }) => ({ label: name, href: site })),
});

export interface ForecastMapView {
    opacity: number;
    /** Slope shading is drawing here and owns the fill colors. */
    outlineOnly: boolean;
    /** Null until a 3D view has reported where it is. */
    area: { center: { lat: number; lng: number }; bounds: readonly number[] } | null;
    /** The mountain this map is about, rated instead of the map center. */
    summit: MapSummit;
}
export interface ForecastLayerOptions {
    document: Document; fetchImpl: typeof fetch;
    /** How this map opens a point: "Right-click". */
    inspect: string;
    /** What the map shows now, or null while the layer is off or cannot draw. */
    read(): ForecastMapView | null;
    onChange(): void;
    /** A load the user is waiting for has finished. */
    onSettled?(message: string): void;
    onCooldown?(): void;
}

export function createForecastLayer({ document, fetchImpl, inspect, read, onChange, onSettled, onCooldown }: ForecastLayerOptions) {
    let waiting = false, cooldowns = '', shapes: readonly ForecastShape[] = [];
    const changed = () => {
        onChange();
        const { pending, placeText, message } = status(), next = JSON.stringify(session.cooldowns());
        if (waiting && !pending) onSettled?.([placeText, message].filter(Boolean).join(' '));
        waiting = pending === true;
        if (next !== cooldowns) { cooldowns = next; onCooldown?.(); }
    };
    const session = createForecastSession({ document, fetchImpl, onChange: changed });
    const lookup: AvalancheLookup = {
        peek: point => forecastReading(session, point),
        // Null after waiting means the menu closed or the layer went off.
        async read(point, signal) { await session.ready(signal, pointBounds(point)); return forecastReading(session, point) ?? { links: [], message: '' }; },
    };
    const place = (view: ForecastMapView): ForecastPlace | null => {
        const { summit, area } = view, bounds = area?.bounds ?? null;
        if (summit) return { place: 'Summit', point: summit === 'loading' ? null : summit, bounds };
        return area && { place: 'Map center', point: { latitude: area.center.lat, longitude: ((area.center.lng + 180) % 360 + 360) % 360 - 180 }, bounds };
    };
    function status(): LayerStatus {
        const view = read(), base = { ...LEGEND, legend: `Regional rating, not for a specific slope. ${inspect} a zone for its full bulletin. Sources:`, providerCooldowns: session.cooldowns() as Record<string, number> };
        const rated = view && place(view);
        if (!rated) return base;
        const current = forecastStatus(session, rated);
        return { ...base, ...current, note: view.outlineOnly ? 'Outline only' : '',
            message: [current.message, !current.pending && view.outlineOnly && 'Slope angle is on, so zones show as outlines only. Their edges may be off screen.'].filter(Boolean).join(' ') };
    }
    return {
        /** The summit arrived, or this map is about another one. */
        changed,
        /** Follows read(): loads while shown, cancels when not. */
        update() {
            const enabled = read() !== null;
            session.update({ enabled });
            // Recent forecasts can be ready while the summit is not.
            waiting = enabled && (waiting || status().pending === true);
        },
        suspend() { waiting = false; session.update({ enabled: false }); },
        draw(paint: (view: AvalancheView, shapes: readonly ForecastShape[]) => void) {
            const view = read();
            shapes = forecastShapes(session.zones(), Date.now(), shapes);
            paint({ visible: view !== null, opacity: view?.opacity ?? 0, outlineOnly: view?.outlineOnly ?? false }, shapes);
        },
        lookup: () => read() ? lookup : undefined,
        status, retry() { const view = read(), rated = view && place(view); session.retry(...rated ? placeAreas(rated) : []); }, cooldowns: session.cooldowns,
        adopt: (deadlines: Partial<Record<ForecastCountry, number>>) => session.adopt(deadlines),
        dispose: session.dispose,
    };
}
