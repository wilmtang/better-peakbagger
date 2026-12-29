// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Pure forecast-zone model: provider adapters, validity and point lookup.
// Source evidence and limits: docs/plans/avalanche-forecast-layer.md.

export type ForecastCountry = 'us' | 'ca';
export type DangerLevel = 0 | 1 | 2 | 3 | 4 | 5; // 0 is an explicit "no rating", never Low.
export type ForecastRing = [number, number][];
export interface ForecastPeriod { from: number; to: number; level: DangerLevel; }
export interface ForecastZone {
    id: string; country: ForecastCountry; name: string; issuer: string; url: string;
    periods: ForecastPeriod[]; expiresAt: number | null;
    polygons: ForecastRing[][]; bounds: [number, number, number, number];
}
/** `until` is when a current danger rating stops applying; null without one. */
export interface ForecastRating { level: DangerLevel; expired: boolean; label: string; until: number | null; }

// Avalanche.org asks third parties to obtain permission before using its feed.
// Keep `us` off until that is recorded in the plan; the adapter is tested.
export const FORECAST_SOURCES: Readonly<Record<ForecastCountry, { enabled: boolean; urls: readonly string[]; label: string; home: string }>> = Object.freeze({
    ca: { enabled: true, label: 'Canadian', home: 'https://avalanche.ca/map',
        urls: ['areas', 'metadata', 'products'].map(name => `https://api.avalanche.ca/forecasts/en/${name}`) },
    us: { enabled: false, label: 'US', home: 'https://avalanche.org/',
        urls: ['https://api.avalanche.org/v2/public/products/map-layer'] },
});
export const FORECAST_LIMITS = Object.freeze({ zones: 300, vertices: 60000, bytes: 2 * 1024 * 1024 });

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

function readGeometry(value: unknown, budget: { vertices: number }): Pick<ForecastZone, 'polygons' | 'bounds'> {
    const geometry = fields(value);
    const raw = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : null;
    if (!Array.isArray(raw) || !raw.length) throw invalid('Invalid forecast boundary.');
    const bounds: ForecastZone['bounds'] = [Infinity, Infinity, -Infinity, -Infinity];
    const polygons = raw.map((polygon: unknown) => {
        if (!Array.isArray(polygon) || !polygon.length) throw invalid('Invalid forecast boundary.');
        return polygon.map((ring: unknown): ForecastRing => {
            if (!Array.isArray(ring) || ring.length < 4) throw invalid('Invalid forecast boundary.');
            budget.vertices += ring.length;
            if (budget.vertices > FORECAST_LIMITS.vertices) throw invalid('Forecast boundaries are too detailed.', 'overflow');
            const points = ring.map((point: unknown): [number, number] => {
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

const CANADIAN_LEVELS: Readonly<Record<string, DangerLevel>> = Object.freeze({ low: 1, moderate: 2, considerable: 3, high: 4, extreme: 5 });

// Three responses describe one publication. Any disagreement means the set was
// read across an update, which is an incomplete result and not a coverage gap.
export function readCanadianForecasts(areas: unknown, metadata: unknown, products: unknown): ForecastZone[] {
    const mismatch = () => invalid('Forecasts changed while loading.', 'mismatch');
    const index = (items: unknown[], key: (item: Fields) => unknown) => {
        const result = new Map<string, Fields>();
        for (const item of items) {
            const id = required(key(fields(item)), 'area', 200);
            if (result.has(id)) throw invalid('Duplicate forecast area.');
            result.set(id, fields(item));
        }
        return result;
    };
    const shapes = index(list(fields(areas).features, 'areas'), item => item.id ?? fields(item.properties).id);
    const details = index(list(metadata, 'metadata'), item => fields(item.area).id);
    const reports = index(list(products, 'products'), item => fields(item.area).id);
    if (!shapes.size) throw invalid('No forecast areas.');
    if (shapes.size !== details.size || shapes.size !== reports.size) throw mismatch();
    const budget = { vertices: 0 };
    return [...shapes].map(([id, shape]) => {
        const detail = details.get(id), report = reports.get(id);
        if (!detail || !report || fields(detail.product).id !== report.id) throw mismatch();
        const url = httpsUrl(detail.url);
        if (url?.hostname !== 'avalanche.ca' || url.port || !url.pathname.startsWith('/en/forecasts/')) throw invalid('Invalid forecast link.');
        const periods = list(detail.icons, 'ratings').map(fields).filter(icon => icon.type === 'ratings').map(icon => ({
            from: time(icon.from), to: time(icon.to),
            // The highest elevation band, which is also what the issuer publishes
            // as the area's overall danger. Unknown words are "no rating".
            level: Math.max(0, ...Object.values(fields(icon.ratings)).map(rating =>
                typeof rating === 'string' && Object.hasOwn(CANADIAN_LEVELS, rating) ? CANADIAN_LEVELS[rating] : 0)) as DangerLevel,
        }));
        return { id: `ca:${id}`, country: 'ca' as const, name: required(fields(detail.product).title, 'name'),
            issuer: required(fields(detail.owner).display, 'issuer', 100), url: url.href,
            periods, expiresAt: time(fields(report.report).validUntil), ...readGeometry(shape.geometry, budget) };
    });
}

export function readUSForecasts(input: unknown): ForecastZone[] {
    const budget = { vertices: 0 }, seen = new Set<string>();
    const features = list(fields(input).features, 'zones');
    if (!features.length) throw invalid('No forecast zones.');
    return features.map(item => {
        const feature = fields(item), zone = fields(feature.properties), id = `us:${feature.id}`;
        if (!Number.isSafeInteger(feature.id) || seen.has(id)) throw invalid('Invalid forecast zone.');
        seen.add(id);
        const danger = zone.danger_level;
        if (typeof danger !== 'number' || !Number.isInteger(danger) || danger < -1 || danger > 5) throw invalid('Unknown danger rating.');
        // A rating with no validity cannot be shown as current.
        const dated = zone.start_date !== null && zone.end_date !== null;
        const from = dated ? time(zone.start_date, true) : 0, expiresAt = dated ? time(zone.end_date, true) : null;
        const url = httpsUrl(zone.link) || httpsUrl(zone.center_link) || new URL(FORECAST_SOURCES.us.home);
        return { id, country: 'us' as const, name: required(zone.name, 'name'), issuer: required(zone.center, 'issuer', 100), url: url.href,
            periods: expiresAt === null ? [] : [{ from, to: expiresAt, level: Math.max(0, danger) as DangerLevel }],
            expiresAt, ...readGeometry(feature.geometry, budget) };
    });
}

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

function inRing(x: number, y: number, ring: ForecastRing) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** Every zone containing the point. Neighbors can overlap across the border. */
export function forecastZonesAt(zones: readonly ForecastZone[], longitude: number, latitude: number): ForecastZone[] {
    return zones.filter(({ bounds, polygons }) => longitude >= bounds[0] && longitude <= bounds[2] && latitude >= bounds[1] && latitude <= bounds[3]
        && polygons.some(([outer, ...holes]) => inRing(longitude, latitude, outer) && !holes.some(hole => inRing(longitude, latitude, hole))));
}
