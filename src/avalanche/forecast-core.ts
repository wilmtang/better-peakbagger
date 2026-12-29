// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Pure forecast-zone model shared by every provider: danger scale, validity and
// point lookup. Nothing here knows which country a zone is in.

import { inRing } from '../maps/canadian-land.ts';

export type DangerLevel = 0 | 1 | 2 | 3 | 4 | 5; // 0 is an explicit "no rating", never Low.
export type ForecastRing = [number, number][];
export interface ForecastPeriod { from: number; to: number; level: DangerLevel; }
export interface ForecastZone {
    id: string; name: string; issuer: string; url: string;
    periods: ForecastPeriod[]; expiresAt: number | null;
    polygons: ForecastRing[][]; bounds: [number, number, number, number];
}
/** `until` is when a current danger rating stops applying; null without one. */
export interface ForecastRating { level: DangerLevel; expired: boolean; label: string; until: number | null; }

// North American public danger scale. Both countries share one table so the
// border never changes a color's meaning.
export const DANGER_SCALE: readonly { level: DangerLevel; label: string; color: string }[] = Object.freeze([
    { level: 1, label: '1 Low', color: '#55b64f' },
    { level: 2, label: '2 Moderate', color: '#f4e500' },
    { level: 3, label: '3 Considerable', color: '#ff9933' },
    { level: 4, label: '4 High', color: '#ed1c24' },
    { level: 5, label: '5 Extreme', color: '#231f20' },
    { level: 0, label: 'No rating', color: '#888888' },
]);
export const dangerColor = (level: DangerLevel) => DANGER_SCALE.find(entry => entry.level === level)!.color;

export function forecastRating(zone: Pick<ForecastZone, 'periods' | 'expiresAt'>, now: number): ForecastRating {
    if (zone.expiresAt !== null && now >= zone.expiresAt) return { level: 0, expired: true, label: 'Forecast expired', until: null };
    const period = zone.periods.find(item => item.from <= now && now < item.to), level = period?.level ?? 0;
    return { level, expired: false, label: DANGER_SCALE.find(entry => entry.level === level)!.label,
        until: level && period ? Math.min(period.to, zone.expiresAt ?? Infinity) : null };
}

/** The next moment any zone's rating can change without a new download. */
export function nextForecastChange(zones: readonly ForecastZone[], now: number): number | null {
    let next = Infinity;
    for (const zone of zones) {
        if (zone.expiresAt !== null && zone.expiresAt <= now) continue;
        for (const at of [zone.expiresAt ?? Infinity, ...zone.periods.flatMap(period => [period.from, period.to])]) if (at > now && at < next) next = at;
    }
    return Number.isFinite(next) ? next : null;
}

/** Every zone containing the point. Neighbors can overlap across the border. */
export function forecastZonesAt(zones: readonly ForecastZone[], longitude: number, latitude: number): ForecastZone[] {
    return zones.filter(({ bounds, polygons }) => longitude >= bounds[0] && longitude <= bounds[2] && latitude >= bounds[1] && latitude <= bounds[3]
        && polygons.some(([outer, ...holes]) => inRing(longitude, latitude, outer) && !holes.some(hole => inRing(longitude, latitude, hole))));
}
