// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { OverlayList } from '../overlay-list.ts';
import type { SettingsData } from '../../settings/settings.ts';
import type { InspectionPoint, LayerReading } from '../map-layer-inspection.ts';
import type { ElevationReading } from '../map-point-readings.ts';
import type { MapPeak } from './peak-catalog.ts';
import type { MapPoint } from './peak-map-renderer.ts';
import type { BasemapStatus } from './peak-map-basemaps.ts';
import type { PeakOverlayView } from './peak-map-overlays.ts';
import type { TerrainMode } from './peak-map-terrain.ts';
import type { NamedPlace } from './place-search-model.ts';
import type { StartSource } from './peak-map-start.ts';
import type { LocationState } from './peak-map-location.ts';

export interface PointReadoutState {
    id: number;
    point: InspectionPoint;
    elevation: ElevationReading;
    rows: { id: string; label: string; heading?: string; reading: LayerReading }[];
    /** Layers whose answer is links. Null while one is loading. */
    actions: { id: string; label: string; reading: LayerReading | null }[];
}

export interface PeakMapState {
    settings: SettingsData | null;
    settingsPending: boolean;
    authorized: boolean;
    webgl: 'idle' | 'starting' | 'ready' | 'unavailable' | 'lost' | 'error';
    basemap: BasemapStatus | null;
    graphicsRetrying: boolean;
    terrain: TerrainMode;
    terrainRetryAt: number;
    terrainConsent: boolean;
    terrainSaving: boolean;
    terrainError: boolean;
    bearing: number;
    layers: PeakOverlayView | null;
    recovering: boolean;
    mapOnly: boolean;
    start: MapPoint;
    startSource: StartSource;
    /** The heading of the start card for a zone, default or location start. */
    startName: string;
    /** One location reader for Use my location on the start card and Go to my location on the map. */
    location: LocationState;
    /** Location was already allowed, so the map is opening near the user without waiting for Load map. */
    opening: boolean;
    pin: MapPoint | null;
    place: NamedPlace | null;
    nearbyPeak: MapPeak | null;
    inspecting: boolean;
    inspection: PointReadoutState | null;
    weatherPoint: InspectionPoint | null;
    weatherLimited: boolean;
    status: 'loading' | 'regional' | 'moving' | 'ready' | 'unavailable';
    peaks: MapPeak[];
    total: number;
    catalogDate: string | null;
    selected: MapPeak | null;
    choices: MapPeak[];
    liveVisible: boolean;
    livePending: boolean;
    liveLimited: boolean;
    liveState: 'idle' | 'ready' | 'verify' | 'unavailable' | 'limited';
    /** Go to my location was used on the loaded map; its result shows until the map moves. */
    locateNotice: boolean;
    choicePoint?: InspectionPoint;
    pointAnchor?: { x: number; y: number };
    /** The current zoom for the point panel's Stats for nerds button. */
    zoomLabel: string;
    statsOpen: boolean;
}

// Below this width the rail becomes a docked sheet (peak-map.css uses the same query).
export const NARROW_LAYOUT = '(width < 760px)';

export const coordinateLabel = (latitude: number, longitude: number) =>
    `${latitude.toFixed(4)}°, ${longitude.toFixed(4)}°`;

export interface MapControlActions {
    basemap(id: string, event: Event): void;
    zoom(delta: number): void;
    terrain(event: MouseEvent): void;
    exitTerrain(): void;
    consentTerrain(event: MouseEvent): void;
    dismissTerrainConsent(): void;
    north(): void;
    locate(event: MouseEvent): void;
    overlayList(list: OverlayList): void;
    overlaysOpen(open: boolean): void;
    layer(id: string, enabled: boolean): void;
    opacity(id: string, value: number): void;
    saveLayers(): void;
    landTypes(types: string[]): void;
    carriers(ids: string[]): void;
    stravaSports(sports: string[]): void;
    capture(id: string): void;
    retryLayer(id: string, event: MouseEvent): void;
}
