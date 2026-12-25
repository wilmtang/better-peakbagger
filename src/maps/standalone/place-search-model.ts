// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { normalizePlace } from '../place-normalize.ts';
import { gpxMetrics } from '../../gpx/gpx-metrics.ts';
import { PARSE_MESSAGES, parseCoordinates } from '../coordinate-parse.ts';
import { MAX_CATALOG_PEAKS, isCatalogDate, normalizeLongitude, type CatalogPeak, type PeakBounds } from './peak-catalog.ts';

export const PLACE_SEARCH_PATH = '/v1/place-search';
export const PLACE_SEARCH_LIMIT = 12;
export const PLACE_QUERY_LIMIT = 96;
export const SEARCH_METADATA_LIMIT = 3_000_000;
export const MAX_SUMMIT_ALIASES = 24;

export const placeKinds = {
    mountain: 'Mountain', pass: 'Mountain pass', lake: 'Lake', reservoir: 'Reservoir',
    glacier: 'Glacier', waterway: 'Waterway', waterfall: 'Waterfall',
} as const;
export type PlaceKind = keyof typeof placeKinds;

const categoryWords: Readonly<Record<string, PlaceKind>> = {
    mountain: 'mountain', mountains: 'mountain', peak: 'mountain', peaks: 'mountain', summit: 'mountain', summits: 'mountain',
    pass: 'pass', passes: 'pass', 'mountain pass': 'pass', 'mountain passes': 'pass', lake: 'lake', lakes: 'lake',
    reservoir: 'reservoir', reservoirs: 'reservoir', glacier: 'glacier', glaciers: 'glacier',
    river: 'waterway', rivers: 'waterway', creek: 'waterway', creeks: 'waterway', stream: 'waterway',
    streams: 'waterway', waterway: 'waterway', waterways: 'waterway', waterfall: 'waterfall', waterfalls: 'waterfall',
};

export interface PlacePoint { lat: number; lon: number }
type Match = 0 | 1 | 2 | 3;
type PlaceSource = { kind: 'wikidata'; peak: CatalogPeak; date: string }
    | { kind: 'geonames'; id: number; peakbaggerId: number | null; date: string };
export interface NamedPlace {
    key: string;
    name: string;
    kind: PlaceKind;
    point: PlacePoint;
    locality: string | null;
    elevation: number | null;
    source: PlaceSource;
    match: Match;
}
export interface CoordinateHit {
    key: 'coordinate';
    name: 'Go to coordinates';
    kind: 'coordinate';
    point: PlacePoint;
    swapped: boolean;
    match: 0;
}
export type PlaceHit = NamedPlace | CoordinateHit;
export interface NameQuery { name: string; type?: PlaceKind; locality?: string }
export type ClassifiedQuery = { kind: 'empty' } | { kind: 'coordinate'; hit: CoordinateHit }
    | { kind: 'local'; name: string; guidance: string }
    | { kind: 'name'; query: NameQuery };
export type SearchMetadataRow = readonly [id: number, locality: string | null, aliases: readonly string[]];

const controls = /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;
export const placeText = (value: unknown, max: number): value is string =>
    typeof value === 'string' && value.length <= max && value.trim().length > 0 && !controls.test(value);

// Names and localities follow the normalization shared with the place-data
// builder (src/maps/place-normalization.json), so keys and matches agree.
export const normalizePlaceLocality = (value: string) => normalizePlace(value, 'locality');
export const normalizePlaceName = (value: string) => normalizePlace(value, 'name');
// What a person typed: the last word stays literal until it is finished.
export const normalizePlaceQuery = (value: string) => normalizePlace(value, 'query');

export function classifyPlaceQuery(input: string): ClassifiedQuery {
    const text = input.trim();
    if (!text) return { kind: 'empty' };
    const parsed = parseCoordinates(text);
    if (parsed.kind === 'point') return { kind: 'coordinate', hit: {
        kind: 'coordinate', key: 'coordinate', name: 'Go to coordinates',
        point: { lat: parsed.lat, lon: parsed.lon }, swapped: parsed.swapped, match: 0,
    } };
    const normalized = text.normalize('NFKC');
    const link = /[a-z][a-z0-9+.-]*:\/\/|^\/\/\S|\b(?:www\.|(?:https?|ftp|geo|mailto|file|data|tel|blob|about|javascript):)/i.test(normalized)
        || /(?:^|[\s(])(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,63}\/\S/iu.test(normalized)
        || /^(?:[\p{L}\p{N}-]+\.)+(?:[\p{L}]{2,63}|xn--[a-z0-9-]+)(?:[:/?#]\S*)?$/iu.test(normalized);
    const hasDigits = /\p{Nd}/u.test(normalized);
    // A standalone word in the name beside one whole long number names a
    // place ("Peak 13762"). Grid references, decimals and several long
    // numbers stay coordinate attempts.
    const nameText = normalized.split(/(?<!\p{Nd}),|,(?!\p{Nd})/u)[0];
    const namedNumber = (normalized.match(/\p{Nd}{5,}/gu)?.length ?? 0) === 1
        && !/[.,]\p{Nd}{5}|\p{Nd}{5,}[.,]\p{Nd}/u.test(normalized)
        && /(?:^|[\s(])\p{L}{2,}(?=$|[\s,)])/u.test(nameText);
    const coordinateLike = /^[\p{Nd}NSEW\s°º˚′″'’"“”.,;:/+\-−()[\]{}]+$/iu.test(normalized) || hasDigits && (
        /\p{Nd}{5}/u.test(normalized) && !namedNumber
        || (normalized.match(/\p{Nd}+[.,]\p{Nd}+/gu)?.length ?? 0) >= 2
        || /(?:^|[\s(])[+\-−]?\p{Nd}{1,3}(?:[.,]\p{Nd}+)?[\s,;/]+[+\-−]\p{Nd}{1,3}(?:[.,]\p{Nd}+)?(?=$|[\s,)])/u.test(normalized)
        || /\b(?:lat(?:itude)?|lon(?:gitude)?|lng|gps|utm|mgrs|easting|northing|zone|grid)\b/iu.test(normalized)
        || /[°º˚′″]/u.test(normalized)
    );
    if (link || coordinateLike || (parsed.kind === 'error' && parsed.message !== PARSE_MESSAGES.pair)) {
        return { kind: 'local', name: text,
            guidance: link && (parsed.kind !== 'error' || parsed.message === PARSE_MESSAGES.pair)
                ? PARSE_MESSAGES.link : parsed.kind === 'error' ? parsed.message : PARSE_MESSAGES.pair };
    }
    // A comma between digits is a thousands separator ("Peak 13,762").
    const [title, ...regions] = text.split(/(?<!\p{Nd}),|,(?!\p{Nd})/u);
    const locality = regions.map(part => part.trim()).filter(Boolean).join(', ');
    let name = title.trim();
    let type: PlaceKind | undefined;
    const colon = name.indexOf(':');
    if (colon > 0) {
        const qualifier = normalizePlaceLocality(name.slice(0, colon));
        type = Object.hasOwn(categoryWords, qualifier) ? categoryWords[qualifier] : undefined;
        if (type) name = name.slice(colon + 1).trim();
    }
    const category = normalizePlaceLocality(name);
    if (!type && Object.hasOwn(categoryWords, category)) { type = categoryWords[category]; name = ''; }
    return { kind: 'name', query: { name, ...(type ? { type } : {}), ...(locality ? { locality } : {}) } };
}

export function validSearchEndpoint(value: unknown): string | null {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.pathname === PLACE_SEARCH_PATH && !url.username && !url.password
            && !url.search && !url.hash ? url.href : null;
    } catch { return null; }
}

export function searchBounds(area: PeakBounds): PeakBounds | null {
    const { west, south, east, north } = area;
    if (![west, south, east, north].every(Number.isFinite) || south >= north || south < -90 || north > 90) return null;
    const width = east < west ? east + 360 - west : east - west;
    if (width <= 0) return null;
    if (width >= 360) return { west: -180, south, east: 180, north };
    const start = normalizeLongitude(west);
    const end = start + width;
    return { west: start, south, east: end > 180 ? normalizeLongitude(end) : end, north };
}

export function inBounds(point: PlacePoint, bounds: PeakBounds) {
    const { west, east, south, north } = bounds;
    const longitude = normalizeLongitude(point.lon);
    return point.lat >= south && point.lat <= north && (west > east
        ? longitude >= west || longitude <= east : longitude >= west && longitude <= east || longitude === -180 && east === 180);
}

function isNumber(value: unknown, min: number, max: number): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function isPeakId(value: unknown): value is number {
    return isNumber(value, -999_999_999, 999_999_999) && Number.isInteger(value) && value !== 0;
}

export function readSearchMetadata(value: unknown, date: string) {
    const data = value as { version?: unknown; date?: unknown; rows?: unknown } | null;
    if (!data || data.version !== 1 || data.date !== date || !Array.isArray(data.rows) || data.rows.length > MAX_CATALOG_PEAKS) {
        throw new Error('Invalid summit search metadata.');
    }
    const rows = new Map<number, SearchMetadataRow>();
    for (const row of data.rows) {
        if (!Array.isArray(row) || row.length !== 3) throw new Error('Invalid summit search row.');
        const [id, locality, aliases] = row as unknown[];
        if (!isPeakId(id) || rows.has(id) || locality !== null && !placeText(locality, 150) || !Array.isArray(aliases)
            || aliases.length > MAX_SUMMIT_ALIASES || !aliases.every(alias => placeText(alias, 150))) {
            throw new Error('Invalid summit search row.');
        }
        rows.set(id, [id, locality, aliases as string[]]);
    }
    return rows;
}

export const placeDistance = (a: PlacePoint, b: PlacePoint) => gpxMetrics.distanceM(a, b);

export function rankPlaces(hits: readonly NamedPlace[], bias: PlacePoint | null) {
    return hits.map(hit => ({ hit, distance: bias ? placeDistance(bias, hit.point) : 0 }))
        .sort((a, b) => a.hit.match - b.hit.match || a.distance - b.distance
            || (b.hit.elevation ?? -Infinity) - (a.hit.elevation ?? -Infinity)
            || (a.hit.key < b.hit.key ? -1 : a.hit.key > b.hit.key ? 1 : 0)).map(({ hit }) => hit);
}

const usPostalNames: Readonly<Record<string, string>> = {
    alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca', colorado: 'co', connecticut: 'ct',
    delaware: 'de', florida: 'fl', georgia: 'ga', hawaii: 'hi', idaho: 'id', illinois: 'il', indiana: 'in', iowa: 'ia',
    kansas: 'ks', kentucky: 'ky', louisiana: 'la', maine: 'me', maryland: 'md', massachusetts: 'ma', michigan: 'mi',
    minnesota: 'mn', mississippi: 'ms', missouri: 'mo', montana: 'mt', nebraska: 'ne', nevada: 'nv',
    'new hampshire': 'nh', 'new jersey': 'nj', 'new mexico': 'nm', 'new york': 'ny', 'north carolina': 'nc',
    'north dakota': 'nd', ohio: 'oh', oklahoma: 'ok', oregon: 'or', pennsylvania: 'pa', 'rhode island': 'ri',
    'south carolina': 'sc', 'south dakota': 'sd', tennessee: 'tn', texas: 'tx', utah: 'ut', vermont: 'vt',
    virginia: 'va', washington: 'wa', 'west virginia': 'wv', wisconsin: 'wi', wyoming: 'wy', 'district of columbia': 'dc',
};

function localityKey(value: string, unitedStates: boolean) {
    const normalized = normalizePlaceLocality(value);
    if (!unitedStates) return ' ' + normalized + ' ';
    const area = normalizePlaceLocality(value.split(',')[0]);
    const postal = Object.hasOwn(usPostalNames, area) ? usPostalNames[area] : '';
    return ' ' + normalized + ' us usa ' + postal + ' ';
}

// An ordered token prefix can start at any word (e.g. "rain" in Mount Rainier).
function matchingWords(needle: string[], words: string[], typo?: (word: string, target: string) => boolean) {
    let index = 0;
    let approximate = false;
    for (const word of words) {
        const target = needle[index];
        if (word.startsWith(target)) index++;
        else if (!approximate && typo?.(word, target)) { index++; approximate = true; }
        if (index === needle.length) return true;
    }
    return false;
}

function oneEdit(a: string, b: string) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let index = 0;
    while (index < a.length && a[index] === b[index]) index++;
    if (a.length !== b.length) {
        const longer = a.length > b.length ? a : b;
        const shorter = longer === a ? b : a;
        return longer.slice(index + 1) === shorter.slice(index);
    }
    if (a.slice(index + 1) === b.slice(index + 1)) return true;
    return a[index] === b[index + 1] && a[index + 1] === b[index] && a.slice(index + 2) === b.slice(index + 2);
}

export function createSummitSearch(peaks: Iterable<CatalogPeak>, metadata: ReadonlyMap<number, SearchMetadataRow>, date: string) {
    const index = [...peaks].map(peak => {
        const row = metadata.get(peak.id);
        const locality = row?.[1] ?? (peak.unitedStates ? 'United States' : null);
        const keys = [peak.name, ...(row?.[2] ?? [])].map(normalizePlaceName);
        return { peak, locality, area: localityKey(locality ?? '', peak.unitedStates), keys, words: keys.map(key => key.split(' ')),
            point: { lat: peak.latitude, lon: peak.longitude } };
    });
    return (query: NameQuery, bounds: PeakBounds | null, bias: PlacePoint | null): NamedPlace[] => {
        if (query.type && query.type !== 'mountain') return [];
        const name = normalizePlaceQuery(query.name);
        const area = normalizePlaceLocality(query.locality ?? '');
        if (!name && (!query.type || !area && !bounds)) return [];
        const words = name.split(' ');
        const regionTokens = area ? area.split(' ').map(token => ' ' + token + ' ') : [];
        const canFuzz = words.some(word => word.length >= 5);
        const hits: NamedPlace[] = [];
        const fuzzy: typeof index = [];
        const add = (entry: (typeof index)[number], match: Match) => hits.push({
            key: 'peak-' + entry.peak.id, name: entry.peak.name, kind: 'mountain', locality: entry.locality,
            elevation: entry.peak.elevation, point: entry.point, source: { kind: 'wikidata', peak: entry.peak, date }, match,
        });
        for (const entry of index) {
            if ((bounds && !inBounds(entry.point, bounds)) || !regionTokens.every(token => entry.area.includes(token))) continue;
            if (name && entry.keys[0] === name) add(entry, 0);
            else if (name && entry.keys.includes(name)) add(entry, 1);
            // An alias-only prefix ("rain" in Rainbow Mountain, an alias of
            // Vinicunca) ranks with typos, after canonical-name prefixes.
            else if (!name || matchingWords(words, entry.words[0])) add(entry, 2);
            else if (entry.words.some(key => matchingWords(words, key))) add(entry, 3);
            else if (canFuzz) fuzzy.push(entry);
        }
        if (hits.length < PLACE_SEARCH_LIMIT) {
            const memo = new Map<string, boolean>();
            const close = (word: string, target: string) => {
                if (target.length < 5 || Math.abs(word.length - target.length) > 1) return false;
                const key = word + ' ' + target;
                const known = memo.get(key);
                if (known !== undefined) return known;
                const result = oneEdit(word, target);
                memo.set(key, result);
                return result;
            };
            for (const entry of fuzzy) if (entry.words.some(key => matchingWords(words, key, close))) add(entry, 3);
        }
        return rankPlaces(hits, bias).slice(0, PLACE_SEARCH_LIMIT);
    };
}

export function readPlaceReply(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid place search response.');
    const data = value as { version?: unknown; dataset?: unknown; results?: unknown; truncated?: unknown };
    if (data.version !== 1) {
        if (Object.hasOwn(data, 'version')) return null;
        throw new Error('Missing place search version.');
    }
    const date = data.dataset;
    if (!isCatalogDate(date) || typeof data.truncated !== 'boolean' || !Array.isArray(data.results) || data.results.length > PLACE_SEARCH_LIMIT) {
        throw new Error('Invalid place search results.');
    }
    const rows: NamedPlace[] = [];
    const ids = new Set<number>();
    const summitIds = new Set<number>();
    for (const raw of data.results) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid place search result.');
        const { id, name, kind, locality, latitude, longitude, elevation, peakbaggerId, match } = raw as Record<string, unknown>;
        if (!isNumber(id, 1, Number.MAX_SAFE_INTEGER) || !Number.isInteger(id) || ids.has(id)
            || typeof kind !== 'string' || !Object.hasOwn(placeKinds, kind) || !placeText(name, 150)
            || (locality !== undefined && !placeText(locality, 150))
            || !isNumber(latitude, -90, 90) || !isNumber(longitude, -180, 180)
            || (elevation !== undefined && !isNumber(elevation, -500, 9000))
            || (peakbaggerId !== undefined && (kind !== 'mountain' || !isPeakId(peakbaggerId) || summitIds.has(peakbaggerId)))
            || (match !== 0 && match !== 1 && match !== 2 && match !== 3)) throw new Error('Invalid place search result.');
        ids.add(id);
        if (peakbaggerId !== undefined) summitIds.add(peakbaggerId as number);
        rows.push({
            key: 'geo-' + id, name, kind: kind as PlaceKind, locality: locality as string | undefined ?? null,
            point: { lat: latitude, lon: normalizeLongitude(longitude) }, elevation: elevation as number | undefined ?? null, match,
            source: { kind: 'geonames', id, peakbaggerId: peakbaggerId as number | undefined ?? null, date },
        });
    }
    return { date, truncated: data.truncated, rows };
}
