// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every provider supplies one table entry and one adapter that names where its
// fields are. Validation, limits, requests, status, drawing and links are shared.
// Source evidence and terms: docs/plans/avalanche-forecast-layer.md.
import type { DangerLevel, ForecastPeriod, ForecastRing, ForecastZone } from './forecast-core.ts';
import { FORECAST_COVERAGE, type ForecastCountry } from './forecast-coverage.ts';

export interface ForecastProvider {
    id: ForecastCountry; name: string; site: string;
    /** As in "Couldn't load US forecasts". */
    adjective: string;
    /** Whole-country requests, so a provider never learns the viewed area. */
    urls: readonly string[];
    covers(bounds: readonly number[]): boolean;
    /** The provider's own map, for a point this extension could not check. */
    mapUrl(point: { latitude: number; longitude: number }): string;
    /** Bodies arrive in the order of `urls`. Throws rather than dropping a zone. */
    read(bodies: readonly unknown[]): ForecastZone[];
}
export const FORECAST_LIMITS = Object.freeze({ zones: 300, vertices: 60000, bytes: 2 * 1024 * 1024 });

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const invalid = (message: string, code = 'invalid-response') => Object.assign(new Error(message), { code });
const text = (value: unknown, limit = 200) => typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
const required = (value: unknown, what: string, limit?: number) => {
    const result = text(value, limit);
    if (!result) throw invalid(`Missing forecast ${what}.`);
    return result;
};
const list = (value: unknown, what: string) => {
    if (!Array.isArray(value) || value.length > FORECAST_LIMITS.zones) throw invalid(`Invalid forecast ${what}.`);
    return value as unknown[];
};

// Date.parse reads an offset-free time as local. The US feed's bare times are
// UTC, so the caller says which contract it is parsing.
function time(value: unknown, bareUtc = false): number {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?$/.test(value)) throw invalid('Invalid forecast time.');
    const offset = /(Z|[+-]\d\d:\d\d)$/.test(value);
    if (!offset && !bareUtc) throw invalid('Forecast time has no offset.');
    const result = Date.parse(offset ? value : `${value}Z`);
    if (!Number.isFinite(result)) throw invalid('Invalid forecast time.');
    return result;
}

/** `budget` counts down across every boundary in one response. */
export function readGeometry(value: unknown, budget: { vertices: number }): Pick<ForecastZone, 'polygons' | 'bounds'> {
    const geometry = fields(value);
    const raw = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : null;
    // Every polygon and ring needs a vertex, so the budget bounds these lists too.
    const items = (members: unknown): unknown[] => {
        if (!Array.isArray(members) || !members.length) throw invalid('Invalid forecast boundary.');
        if (members.length > budget.vertices) throw invalid('Forecast boundaries are too detailed.', 'overflow');
        return Array.from(members as unknown[]); // a sparse list fails instead of being skipped
    };
    const bounds: ForecastZone['bounds'] = [Infinity, Infinity, -Infinity, -Infinity];
    const polygons = items(raw).map(polygon => {
        return items(polygon).map((ring): ForecastRing => {
            if (!Array.isArray(ring) || ring.length < 4) throw invalid('Invalid forecast boundary.');
            budget.vertices -= ring.length;
            if (budget.vertices < 0) throw invalid('Forecast boundaries are too detailed.', 'overflow');
            const points = Array.from(ring as unknown[], (point): [number, number] => {
                const [lon, lat] = Array.isArray(point) ? point as unknown[] : [];
                if (typeof lon !== 'number' || typeof lat !== 'number' || !(Math.abs(lon) <= 180) || !(Math.abs(lat) <= 90)) throw invalid('Invalid forecast boundary.');
                bounds[0] = Math.min(bounds[0], lon); bounds[1] = Math.min(bounds[1], lat);
                bounds[2] = Math.max(bounds[2], lon); bounds[3] = Math.max(bounds[3], lat);
                return [lon, lat];
            });
            const first = points[0], last = points[points.length - 1];
            if (first[0] !== last[0] || first[1] !== last[1]) throw invalid('Unclosed forecast boundary.');
            return points;
        });
    });
    return { polygons, bounds };
}

function httpsUrl(value: unknown): URL | null {
    if (typeof value !== 'string' || value.length > 2000) return null;
    try {
        const url = new URL(value);
        // The one issuer still published as http; its host redirects to HTTPS.
        if (url.protocol === 'http:' && !url.port && /^(www\.)?missoulaavalanche\.org$/.test(url.hostname)) url.protocol = 'https:';
        return url.protocol === 'https:' && !url.username && !url.password ? url : null;
    } catch { return null; }
}

// What an adapter extracts. Fields typed unknown are checked once, in zones().
interface ZoneRecord { key: unknown; name: unknown; issuer: unknown; url: URL; periods: ForecastPeriod[]; expiresAt: number | null; geometry: unknown; }
function zones(country: ForecastCountry, records: ZoneRecord[]): ForecastZone[] {
    if (!records.length) throw invalid('No forecast zones.');
    const budget = { vertices: FORECAST_LIMITS.vertices }, seen = new Set<string>();
    return records.map(({ key, name, issuer, url, periods, expiresAt, geometry }) => {
        const id = `${country}:${required(typeof key === 'number' ? String(key) : key, 'zone ID')}`;
        if (seen.has(id)) throw invalid('Duplicate forecast zone.');
        seen.add(id);
        return { id, name: required(name, 'name'), issuer: required(issuer, 'issuer', 100), url: url.href, periods, expiresAt, ...readGeometry(geometry, budget) };
    });
}

const CANADIAN_LEVELS: Readonly<Record<string, DangerLevel>> = Object.freeze({ low: 1, moderate: 2, considerable: 3, high: 4, extreme: 5 });

// Three responses describe one publication. Any disagreement means the set was
// read across an update, which is an incomplete result and not a coverage gap.
function readCanada([areas, metadata, products]: readonly unknown[]): ForecastZone[] {
    const byArea = (items: unknown[]) => new Map(items.map(item => [fields(fields(item).area).id, fields(item)]));
    const shapes = list(fields(areas).features, 'areas').map(fields);
    const details = byArea(list(metadata, 'metadata')), reports = byArea(list(products, 'products'));
    const mismatch = () => invalid('Forecasts changed while loading.', 'mismatch');
    if (shapes.length !== details.size || shapes.length !== reports.size) throw mismatch();
    return zones('ca', shapes.map(shape => {
        const key = shape.id ?? fields(shape.properties).id, detail = details.get(key), report = reports.get(key);
        if (!detail || !report || fields(detail.product).id !== report.id) throw mismatch();
        const url = httpsUrl(detail.url);
        if (url?.hostname !== 'avalanche.ca' || url.port || !url.pathname.startsWith('/en/forecasts/')) throw invalid('Invalid forecast link.');
        return { key, name: fields(detail.product).title, issuer: fields(detail.owner).display, url, geometry: shape.geometry,
            expiresAt: time(fields(report.report).validUntil),
            periods: list(detail.icons, 'ratings').map(fields).filter(icon => icon.type === 'ratings').map(icon => ({
                from: time(icon.from), to: time(icon.to),
                // The highest elevation band, which is also what the issuer publishes
                // as the area's overall danger. Unknown words are "no rating".
                level: Math.max(0, ...Object.values(fields(icon.ratings)).map(rating =>
                    typeof rating === 'string' && Object.hasOwn(CANADIAN_LEVELS, rating) ? CANADIAN_LEVELS[rating] : 0)) as DangerLevel,
            })) };
    }));
}

const AVALANCHE_ORG = 'https://avalanche.org/';
function readUS([map]: readonly unknown[]): ForecastZone[] {
    return zones('us', list(fields(map).features, 'zones').map(fields).map(feature => {
        const zone = fields(feature.properties), danger = zone.danger_level;
        if (typeof danger !== 'number' || !Number.isInteger(danger) || danger < -1 || danger > 5) throw invalid('Unknown danger rating.');
        // A rating with no validity cannot be shown as current.
        const dated = zone.start_date !== null && zone.end_date !== null, expiresAt = dated ? time(zone.end_date, true) : null;
        return { key: feature.id, name: zone.name, issuer: zone.center, geometry: feature.geometry, expiresAt,
            url: httpsUrl(zone.link) || httpsUrl(zone.center_link) || new URL(AVALANCHE_ORG),
            periods: expiresAt === null ? [] : [{ from: time(zone.start_date, true), to: expiresAt, level: Math.max(0, danger) as DangerLevel }] };
    }));
}

export const FORECAST_PROVIDERS: readonly ForecastProvider[] = Object.freeze([
    { id: 'ca', name: 'Avalanche Canada', site: 'https://avalanche.ca/', adjective: 'Canadian', covers: FORECAST_COVERAGE.ca, read: readCanada,
        urls: ['areas', 'metadata', 'products'].map(name => `https://api.avalanche.ca/forecasts/en/${name}`),
        mapUrl: ({ latitude, longitude }) => `https://avalanche.ca/map?lat=${latitude.toFixed(5)}&lng=${longitude.toFixed(5)}` },
    { id: 'us', name: 'Avalanche.org', site: AVALANCHE_ORG, adjective: 'US', covers: FORECAST_COVERAGE.us, read: readUS,
        urls: ['https://api.avalanche.org/v2/public/products/map-layer'], mapUrl: () => AVALANCHE_ORG },
]);
