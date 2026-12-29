// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// One forecast layer per map owner: Peakbagger's maps in 2D or 3D, and the
// standalone map. Zones, row, legend and links all read the same session here,
// so no two of them can describe different forecasts.
import type { AvalancheLookup, LayerStatus } from '../maps/map-layer-inspection.ts';
import type { AvalancheView } from '../maps/avalanche-style.ts';
import { DANGER_SCALE } from './forecast-core.ts';
import type { ForecastCountry } from './forecast-coverage.ts';
import { FORECAST_PROVIDERS } from './forecast-providers.ts';
import { forecastReading, forecastStatus, pointBounds } from './forecast-reading.ts';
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
    const session = createForecastSession({ document, fetchImpl, onChange() {
        onChange();
        const { pending, centerText, message } = status(), next = JSON.stringify(session.cooldowns());
        if (waiting && !pending) onSettled?.([centerText, message].filter(Boolean).join(' '));
        waiting = pending === true;
        if (next !== cooldowns) { cooldowns = next; onCooldown?.(); }
    } });
    const lookup: AvalancheLookup = {
        peek: point => forecastReading(session, point),
        // Null after waiting means the menu closed or the layer went off.
        async read(point, signal) { await session.ready(signal, pointBounds(point)); return forecastReading(session, point) ?? { links: [], message: '' }; },
    };
    function status(): LayerStatus {
        const view = read(), base = { ...LEGEND, legend: `Regional rating, not for a specific slope. ${inspect} a zone for its full bulletin. Sources:`, providerCooldowns: session.cooldowns() as Record<string, number> };
        if (!view?.area) return base;
        const { center, bounds } = view.area, longitude = ((center.lng + 180) % 360 + 360) % 360 - 180;
        const current = forecastStatus(session, { center: { latitude: center.lat, longitude }, bounds });
        return { ...base, ...current, note: view.outlineOnly ? 'Outline only' : '',
            message: [current.message, !current.pending && view.outlineOnly && 'Slope angle is on, so zones show as outlines only. Their edges may be off screen.'].filter(Boolean).join(' ') };
    }
    return {
        /** Follows read(): loads while shown, cancels when not. */
        update() { session.update({ enabled: read() !== null }); },
        suspend() { session.update({ enabled: false }); },
        draw(paint: (view: AvalancheView, shapes: readonly ForecastShape[]) => void) {
            const view = read();
            shapes = forecastShapes(session.zones(), Date.now(), shapes);
            paint({ visible: view !== null, opacity: view?.opacity ?? 0, outlineOnly: view?.outlineOnly ?? false }, shapes);
        },
        lookup: () => read() ? lookup : undefined,
        status, retry: () => session.retry(read()?.area?.bounds), cooldowns: session.cooldowns,
        adopt: (deadlines: Partial<Record<ForecastCountry, number>>) => session.adopt(deadlines),
        dispose: session.dispose,
    };
}
