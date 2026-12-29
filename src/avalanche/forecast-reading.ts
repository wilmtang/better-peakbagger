// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { dangerColor, forecastRating, forecastZonesAt, type ForecastZone } from './forecast-core.ts';
import type { ForecastSession } from './forecast-session.ts';

export interface ForecastLink { title: string; name: string; detail: string; source?: string; color?: string; href: string; }
export interface ForecastReading { links: ForecastLink[]; message: string; }
export interface ForecastPoint { latitude: number; longitude: number; }

type Forecasts = Pick<ForecastSession, 'zones' | 'status' | 'cooldowns'>;
export const pointBounds = ({ latitude, longitude }: ForecastPoint) => [longitude, latitude, longitude, latitude];
const sentence = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ');
/** "US" or "Canadian and US", for the providers that failed. */
const adjectives = (providers: readonly { adjective: string }[]) => providers.map(({ adjective }) => adjective).join(' and ');

/** The user's own clock, with the day only when it is not today. */
export function untilText(until: number, now: number): string {
    const end = new Date(until), sameDay = end.toDateString() === new Date(now).toDateString();
    const time = end.toLocaleTimeString([], { hour: 'numeric', ...end.getMinutes() ? { minute: '2-digit' } : {} });
    // Unbroken, so a narrow menu never leaves "AM" on a line of its own.
    return `until ${`${sameDay ? '' : `${end.toLocaleDateString([], { weekday: 'short' })} `}${time}`.replace(/\s/g, '\u00a0')}`;
}

const ratingText = (zone: ForecastZone, now: number, separator: string) => {
    const { label, until } = forecastRating(zone, now);
    // "3 Considerable" stays on one line.
    const rating = label.replace(/^(\d) /, '$1\u00a0');
    return until === null ? rating : `${rating}${separator}${untilText(until, now)}`;
};

/** What the loaded forecasts say about one point. A loaded zone never waits for
 *  the other provider; "no zone" needs an answer from every one that could cover
 *  the point, and is null until then. */
export function forecastReading(forecasts: Forecasts, point: ForecastPoint, now = Date.now()): ForecastReading | null {
    const { pending, missing } = forecasts.status(pointBounds(point));
    const links = forecastZonesAt(forecasts.zones(), point.longitude, point.latitude).map((zone): ForecastLink => ({ title: 'Avalanche forecast', name: zone.name,
        detail: ratingText(zone, now, ' · '), source: zone.issuer, color: dangerColor(forecastRating(zone, now).level), href: zone.url }));
    if (!links.length && pending) return null;
    if (!links.length) links.push(...missing.map(provider => ({ title: 'Find a forecast', name: provider.name, detail: `Couldn’t check ${provider.adjective} forecasts.`, href: provider.mapUrl(point) })));
    return { links, message: links.length ? '' : 'No avalanche forecast zone here' };
}

/** The overlay row: the rating at the map's center, and trouble with any
 *  provider that could cover the view. */
export function forecastStatus(forecasts: Forecasts, view: { center: ForecastPoint; bounds: readonly number[] }, now = Date.now()) {
    const { pending: first, retrying, failed, missing, partial, retryAt } = forecasts.status(view.bounds), pending = first || retrying, error = failed.length > 0;
    const zones = forecastZonesAt(forecasts.zones(), view.center.longitude, view.center.latitude), at = forecasts.status(pointBounds(view.center));
    const saved = error && !missing.length, deadlines = forecasts.cooldowns();
    const center = zones.length === 1 ? `Map center: ${ratingText(zones[0], now, ' ')}.` : zones.length ? `Map center: ${zones.map(zone => `${zone.name}, ${ratingText(zone, now, ' ')}`).join('; ')}.` : '';
    return { pending, error, saved, partial, retry: error, retryAt,
        center: zones.length > 1 ? `${zones.length} zones` : zones.length ? forecastRating(zones[0], now).label : 'No zone here',
        centerLinks: zones.map(zone => ({ label: `${zone.name} forecast`, href: zone.url })),
        message: sentence(center, ...pending ? ['Loading avalanche forecasts…'] : [
            missing.length > 0 && `Couldn’t load ${adjectives(missing)} forecasts.`,
            saved && `Couldn’t refresh ${adjectives(failed)} forecasts. Showing loaded ones until they expire.`,
            ...failed.map(({ id, name }) => (deadlines[id] ?? 0) > now && `${name} is busy ${untilText(deadlines[id]!, now)}.`),
            !zones.length && !at.pending && !at.missing.length && 'No forecast zone at the map center.']) };
}
