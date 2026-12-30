// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { readStravaSports } from './strava-sports.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';
import { FORECAST_COVERAGE } from '../avalanche/forecast-coverage.ts';
import { readWildfireRecords } from './wildfire-core.ts';
import { DEFAULT_OVERLAY_ORDER, readOverlayOrder } from './map-overlay-order.ts';
import { sentinelTarget } from './sentinel-core.ts';
import { readSnotelMapOcclusions, type SnotelMapOcclusion } from '../snow/snotel-map-data.ts';

type Fields = Record<string, unknown>;
const finite = (value: unknown): value is number => Number.isFinite(value);
const text = (value: unknown, limit = 400) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, limit) : '';
export const readAttributionInset = (value: unknown) => finite(value) && value >= 0 && value <= 1 ? value : 0;
/** The 3D view's own center: a tilted view's bounds reach toward the horizon. */
export function readMapCenter(input: unknown): { lat: number; lng: number } | null {
    const value = input as Fields | null | undefined;
    return finite(value?.lat) && finite(value?.lng) && Math.abs(value.lat) <= 90 ? { lat: value.lat, lng: value.lng } : null;
}
// The 3D camera while Stats for nerds is open: numbers only, no position. The
// frame and the page each check it, because page scripts can post here too.
export interface TerrainStats { camera: number; pitch: number; bearing: number; width: number; height: number; boxes?: SnotelMapOcclusion[] }
export function readTerrainStats(input: unknown): TerrainStats | null {
    const value = input as Fields | null | undefined;
    const within = (number: unknown, low: number, high: number): number is number => finite(number) && number >= low && number <= high;
    if (!value || !within(value.camera, -2, 24) || !within(value.pitch, 0, 90) || !within(value.bearing, -360, 360)
        || !within(value.width, 1, 16384) || !within(value.height, 1, 16384)) return null;
    return { camera: value.camera, pitch: value.pitch, bearing: (value.bearing + 360) % 360, width: Math.round(value.width), height: Math.round(value.height),
        ...(value.boxes === undefined ? {} : { boxes: readSnotelMapOcclusions(value.boxes) }) };
}
const cooldownEntry = (value: unknown) => finite(value) && value > Date.now() && value <= Date.now() + 86400000 ? value : 0;
// Layers with several providers keep a deadline for each one.
const cooldownSet = (keys: readonly string[]) => {
    const read = (input: unknown): Record<string, number> => {
        const value = input as Fields | null | undefined;
        return Object.fromEntries(keys.filter(key => cooldownEntry(value?.[key])).map(key => [key, value?.[key] as number]));
    };
    return { read, merge(current: unknown, incoming: unknown) {
        const merged = read(current);
        for (const [key, deadline] of Object.entries(read(incoming))) merged[key] = Math.max(merged[key] || 0, deadline);
        return merged;
    } };
};
export const { read: readLandCooldowns, merge: mergeLandCooldowns } = cooldownSet(['us', 'bc', 'ab']);
export const { read: readSlopeCooldowns, merge: mergeSlopeCooldowns } = cooldownSet(Schema.SLOPE_SOURCES);
export const { read: readForecastCooldowns } = cooldownSet(Object.keys(FORECAST_COVERAGE));
// A renderer and its menu each read the setting, so a status can describe the
// other side's previous source. Accept only the confirmed one, or the
// renderer's own failure to read the setting. Null means ignore it.
export function acceptSlopeStatus(current: unknown, next: { slopeSource?: SlopeProvider | null; error?: boolean; retryAt: number; providerCooldowns: Record<string, number> }, source: SlopeProvider | null) {
    const from = next.slopeSource ?? null;
    if (from !== source && (from || !next.error)) return null;
    const providerCooldowns = mergeSlopeCooldowns(mergeSlopeCooldowns(current, next.providerCooldowns), from ? { [from]: next.retryAt } : {});
    return { providerCooldowns, retryAt: from ? providerCooldowns[from] || 0 : 0 };
}
export function readLayerSnapshot(input: unknown) {
    const value = input as (Fields & { revision: number; cooldowns?: Fields; customOpacity?: Record<string, number>; customReloads?: Record<string, number> }) | null | undefined;
    if (!value || !Number.isSafeInteger(value.revision) || value.revision < 1) return null;
    const cooldowns = Object.fromEntries(Schema.MAP_OVERLAY_IDS.map(id => [id,
        cooldownEntry(value.cooldowns?.[id])]));
    // The snapshot deliberately carries no slope source. Every receiver reads the
    // confirmed setting itself; only per-provider deadlines travel.
    return { revision: value.revision, state: Schema.mapOverlayState(value.state), capture: sentinelTarget(value.capture), menuOpen: value.menuOpen === true, cooldowns,
        landCooldowns: readLandCooldowns(value.landCooldowns), slopeCooldowns: readSlopeCooldowns(value.slopeCooldowns), forecastCooldowns: readForecastCooldowns(value.forecastCooldowns), landTypes: Schema.mapLandTypes(value.landTypes), carriers: Schema.mapCarriers(value.carriers), stravaSports: readStravaSports(value.stravaSports), custom: Schema.customOverlay.selection(value.custom),
        order: readOverlayOrder(value.order) ?? [...DEFAULT_OVERLAY_ORDER],
        customSession: typeof value.customSession === 'string' && /^[a-z0-9-]{1,80}$/i.test(value.customSession) ? value.customSession : '',
        customRevision: Number.isSafeInteger(value.customRevision) ? value.customRevision : 0,
        customOpacity: Object.fromEntries(Schema.customOverlay.selection(value.custom).filter(item => Number.isFinite(value.customOpacity?.[item.id]) && value.customOpacity![item.id]! >= 0 && value.customOpacity![item.id]! <= 100).map(item => [item.id, value.customOpacity![item.id]!])),
        customReloads: Object.fromEntries(Schema.customOverlay.selection(value.custom).map(item => [item.id, Number.isSafeInteger(value.customReloads?.[item.id]) ? value.customReloads![item.id]! : 0])) };
}
export function readLayerStatus(input: unknown) {
    const value = input as (Fields & { id: string; count: number; revision: number; loadedAt: number; retryAt: number }) | null | undefined;
    if (!value || !Schema.MAP_OVERLAY_IDS.includes(value.id)) return null;
    return { id: value.id, revision: Number.isSafeInteger(value.revision) ? value.revision : 0,
        pending: value.pending === true,
        ...(value.id === 'wildfire' ? { count: Number.isInteger(value.count) && value.count >= 0 && value.count <= 4000 ? value.count : 0,
            saved: value.saved === true, overflow: value.overflow === true, fires: readWildfireRecords(value.fires),
            loadedAt: Number.isFinite(value.loadedAt) && value.loadedAt > 0 && value.loadedAt <= Date.now() + 300000 ? value.loadedAt : 0 } : {}), capturePending: value.id === 'sentinel' && value.capturePending === true,
        error: value.error === true, partial: value.id !== 'snotel' && value.partial === true,
        captureError: value.id === 'sentinel' && value.captureError === true,
        providerCooldowns: value.id === 'land' ? readLandCooldowns(value.providerCooldowns) : value.id === 'slope' ? readSlopeCooldowns(value.providerCooldowns) : {},
        ...(value.id === 'slope' ? { slopeSource: Schema.slopeSource(value.slopeSource) } : {}),
        retry: value.retry === true, permission: ['land', 'strava'].includes(value.id) && value.permission === true,
        stravaPage: value.id === 'strava' && value.stravaPage === true,
        ...(value.id === 'strava' ? { failedSports: readStravaSports(value.failedSports ?? []) } : {}),
        retryAt: cooldownEntry(value.retryAt),
        message: text(value.message), capture: text(value.capture, 120), target: sentinelTarget(value.target),
        captures: Array.isArray(value.captures) ? value.captures.slice(0, 100).map((choice: Fields | null | undefined) => ({ id: text(choice?.id, 120), label: text(choice?.label, 180), title: text(choice?.title, 180) })) : undefined };
}
export function readBasemapChoices(value: unknown) {
    if (!Array.isArray(value) || value.length > 100) return [];
    return value.filter(choice => typeof choice?.id === 'string' && choice.id.length <= 80 && typeof choice.label === 'string')
        .map(choice => ({ id: choice.id, label: text(choice.label, 180), disabled: choice.disabled === true }));
}
