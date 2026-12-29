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

/** What the overlay row and settings describe: the rated place, null while a
 *  summit is still being looked up, and the view, null before it is known. */
export interface ForecastPlace { place: 'Summit' | 'Map center'; point: ForecastPoint | null; bounds: readonly number[] | null; }
/** Separate areas: a box around both could reach a country neither touches. */
export const placeAreas = ({ point, bounds }: ForecastPlace) => [...bounds ? [bounds] : [], ...point ? [pointBounds(point)] : []];

/** What is known at the rated place, and apart from it, trouble with any
 *  provider that could cover it or the view. */
export function forecastStatus(forecasts: Forecasts, view: ForecastPlace, now = Date.now()) {
    const { place, point } = view, { pending, retrying, failed, missing, partial, retryAt } = forecasts.status(...placeAreas(view)), error = failed.length > 0;
    const zones = point ? forecastZonesAt(forecasts.zones(), point.longitude, point.latitude) : [], at = point && forecasts.status(pointBounds(point));
    const saved = failed.filter(provider => !missing.includes(provider)), deadlines = forecasts.cooldowns();
    const rated = zones.length > 0, placeText = zones.length === 1 ? `${place}: ${ratingText(zones[0], now, ' ')}.` : rated ? `${place}: ${zones.map(zone => `${zone.name}, ${ratingText(zone, now, ' ')}`).join('; ')}.`
        : !at || at.pending && !at.retrying ? `${place}: loading…` : at.unloaded.length ? `${place}: forecast unavailable.` : `No forecast zone at the ${place.toLowerCase()}.`;
    return { pending: pending || retrying || !point, error, saved: error && !missing.length, partial, retry: error, retryAt,
        placeLabel: place, rated, placeText, rating: rated ? [...new Set(zones.map(zone => forecastRating(zone, now).label))].join(', ') : 'No zone here',
        placeLinks: rated ? zones.map(zone => ({ label: `${zone.name} forecast`, href: zone.url }))
            : at?.unloaded.map(provider => ({ label: `Check ${provider.name}`, href: provider.mapUrl(point!) })) ?? [],
        // The place already says that a first load is under way.
        message: retrying ? 'Loading avalanche forecasts…' : sentence(
            missing.length > 0 && `Couldn’t load ${adjectives(missing)} forecasts.`,
            saved.length > 0 && `Couldn’t refresh ${adjectives(saved)} forecasts. Showing loaded ones until they expire.`,
            ...failed.map(({ id, name }) => (deadlines[id] ?? 0) > now && `${name} is busy ${untilText(deadlines[id]!, now)}.`)) };
}
