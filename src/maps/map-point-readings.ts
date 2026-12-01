// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ServiceBusyError, type InspectableMapLayer, type InspectionPoint, type LayerInspectionContext, type LayerReading } from './map-layer-inspection.ts';

export type ElevationReading =
    | { kind: 'loading' | 'unavailable' | 'limited' }
    | { kind: 'ready'; meters: number };

export interface ElevationReader {
    lookup(point: InspectionPoint, options: { signal: AbortSignal }): Promise<number | null>;
    clear(): void;
}

export function prepareMapPointReadings(point: InspectionPoint, context: LayerInspectionContext | null, layers: InspectableMapLayer[]) {
    const applicable = context ? layers.filter(layer => layer.applicable(context, point)) : [];
    return {
        applicable,
        // `only` resumes a subset, such as the reads a hidden tab paused.
        start(client: ElevationReader, signal: AbortSignal, output: {
            elevation: (reading: ElevationReading) => void;
            layer: (layer: InspectableMapLayer, reading: LayerReading) => void;
        }, only?: { elevation: boolean; layer: (layer: InspectableMapLayer) => boolean }) {
            const deliverElevation = (value: ElevationReading) => { if (!signal.aborted) output.elevation(value); };
            const deliverLayer = (layer: InspectableMapLayer, value: LayerReading) => { if (!signal.aborted) output.layer(layer, value); };
            if (!only || only.elevation) void (async () => {
                try {
                    if (signal.aborted) return;
                    const meters = await client.lookup(point, { signal });
                    deliverElevation(meters !== null && Number.isFinite(meters) ? { kind: 'ready', meters } : { kind: 'unavailable' });
                } catch (failure) {
                    deliverElevation((failure as { code?: string } | null)?.code === 'rate-limit' ? { kind: 'limited' } : { kind: 'unavailable' });
                }
            })();
            for (const layer of applicable) {
                if (only && !only.layer(layer)) continue;
                void Promise.resolve().then(() => layer.rightClick(point, context!, signal)).then(
                    reading => deliverLayer(layer, reading),
                    (error: unknown) => deliverLayer(layer, {
                        value: error instanceof ServiceBusyError ? 'Service busy' : 'Unavailable',
                        detail: 'Point information could not be loaded. Close and inspect the point again to retry.',
                    }),
                );
            }
        },
    };
}
