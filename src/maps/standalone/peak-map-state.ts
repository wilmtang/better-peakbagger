// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SettingsData } from '../../settings/settings.ts';
import type { InspectionPoint, LayerReading } from '../map-layer-inspection.ts';
import type { ElevationReading } from '../map-point-readings.ts';
import type { CatalogPeak } from './peak-catalog.ts';
import type { BaseMapStatus, MapPoint } from './peak-map-renderer.ts';

export interface PointReadoutState {
    id: number;
    point: InspectionPoint;
    elevation: ElevationReading;
    rows: { id: string; label: string; reading: LayerReading }[];
}

export interface PeakMapState {
    settings: SettingsData | null;
    authorized: boolean;
    basemap: BaseMapStatus | null;
    retryBlocked: boolean;
    recovering: boolean;
    credits: string[];
    start: MapPoint;
    customStart: boolean;
    query: string;
    pin: boolean;
    searchNotice: string | null;
    inspecting: boolean;
    inspection: PointReadoutState | null;
    weatherPoint: InspectionPoint | null;
    weatherLimited: boolean;
    status: 'loading' | 'regional' | 'moving' | 'ready' | 'unavailable';
    peaks: CatalogPeak[];
    total: number;
    catalogDate: string | null;
    selected: CatalogPeak | null;
    choices: CatalogPeak[];
    choicePoint?: InspectionPoint;
    pointAnchor?: { x: number; y: number };
}

export const coordinateLabel = (latitude: number, longitude: number) =>
    `${latitude.toFixed(4)}°, ${longitude.toFixed(4)}°`;
