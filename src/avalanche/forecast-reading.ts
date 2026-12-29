// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { regionCoverage, US_REGIONS } from '../maps/canadian-land.ts';
import { dangerColor, FORECAST_SOURCES, forecastRating, forecastZonesAt, type ForecastCountry } from './forecast-core.ts';
import type { ForecastSession } from './forecast-session.ts';

export interface ForecastLink { title: string; name: string; detail: string; source?: string; color?: string; href: string; }
export interface ForecastReading { links: ForecastLink[]; message: string; }
export interface ForecastPoint { latitude: number; longitude: number; }

const inUS = ({ latitude, longitude }: ForecastPoint) => regionCoverage([longitude, latitude, longitude, latitude], US_REGIONS, 0);
const fallback = (country: ForecastCountry, point: ForecastPoint) => {
    const url = new URL(FORECAST_SOURCES[country].home);
    if (country === 'ca') { url.searchParams.set('lat', point.latitude.toFixed(5)); url.searchParams.set('lng', point.longitude.toFixed(5)); }
    return url.href;
};

/** The user's own clock, with the day only when it is not today. */
export function untilText(until: number, now: number): string {
    const end = new Date(until), sameDay = end.toDateString() === new Date(now).toDateString();
    const time = end.toLocaleTimeString([], { hour: 'numeric', ...end.getMinutes() ? { minute: '2-digit' } : {} });
    // Unbroken, so a narrow menu never leaves "AM" on a line of its own.
    return `until ${`${sameDay ? '' : `${end.toLocaleDateString([], { weekday: 'short' })} `}${time}`.replace(/\s/g, '\u00a0')}`;
}

/** What the loaded forecasts say about one point. A miss is only reported as
 *  "no zone" when every source that could cover it has answered. */
export function forecastReading(session: Pick<ForecastSession, 'zones' | 'status'>, point: ForecastPoint, now = Date.now(), sources: Readonly<Record<ForecastCountry, { enabled: boolean }>> = FORECAST_SOURCES): ForecastReading {
    const links = forecastZonesAt(session.zones(), point.longitude, point.latitude).map((zone): ForecastLink => {
        const rating = forecastRating(zone, now);
        return { title: 'Avalanche forecast', name: zone.name, detail: rating.until === null ? rating.label : `${rating.label} · ${untilText(rating.until, now)}`, source: zone.issuer, color: dangerColor(rating.level), href: zone.url };
    });
    if (links.length) return { links, message: '' };
    if (!sources.us.enabled && inUS(point)) return { links: [{ title: 'Find a US forecast', name: 'Avalanche.org', detail: 'US zones aren’t on this map yet.', href: fallback('us', point) }], message: '' };
    const { failed, loaded } = session.status();
    const missing = failed.filter(country => !loaded.includes(country));
    if (missing.length) return { message: '', links: missing.map(country => ({ title: 'Find a forecast', name: country === 'ca' ? 'Avalanche Canada' : 'Avalanche.org',
        detail: `Couldn’t check ${FORECAST_SOURCES[country].label} forecasts.`, href: fallback(country, point) })) };
    return { links: [], message: 'No avalanche forecast zone here' };
}

/** The row and detail text for the map's center. */
export function forecastCenter(session: Pick<ForecastSession, 'zones' | 'status'>, point: ForecastPoint, now = Date.now(), sources: Readonly<Record<ForecastCountry, { enabled: boolean }>> = FORECAST_SOURCES): { value: string; message: string } {
    const zones = forecastZonesAt(session.zones(), point.longitude, point.latitude);
    if (zones.length) {
        const ratings = zones.map(zone => forecastRating(zone, now).label);
        return { value: zones.length > 1 ? `${zones.length} zones` : ratings[0], message: `Map center: ${zones.map((zone, i) => `${zone.name}, ${ratings[i]}`).join('; ')}.` };
    }
    if (!sources.us.enabled && inUS(point)) return { value: 'Canada only', message: 'US zones aren’t on this map yet. Right-click for a US forecast link.' };
    return { value: 'No zone here', message: 'No forecast zone at the map center.' };
}
