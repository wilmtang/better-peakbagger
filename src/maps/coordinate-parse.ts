// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Local coordinate reading for the peak map's "Go to coordinates" search.
// Pure: no DOM, no network. The text the user types never leaves this module.
// The accepted forms and their precedence are specified in
// docs/plans/coordinate-search.md; the tests pin each one.

import { gpxMetrics } from '../gpx/gpx-metrics.ts';
import { units } from '../ui/units.ts';

// Web Mercator's latitude limit. Both renderers clamp there, so a point beyond
// it cannot be shown or pinned.
export const MAP_MAX_LATITUDE = 85.0511287;

export type ParseResult =
    | { readonly kind: 'empty' }
    | { readonly kind: 'point'; readonly lat: number; readonly lon: number; readonly swapped: boolean }
    | { readonly kind: 'error'; readonly message: string };

export const PARSE_MESSAGES = Object.freeze({
    pair: 'Enter latitude and longitude',
    latitude: 'Latitude must be between −90 and 90',
    longitude: 'Longitude must be between −180 and 180',
    coverage: 'Outside map coverage',
    sixty: 'Minutes and seconds must be below 60',
    sign: 'A minus sign contradicts N or E',
    axes: 'Use one N/S value and one E/W value',
    mark: 'Mark both values with N/S and E/W',
    grouping: 'Add N/S/E/W or ° to use degrees and minutes',
    comma: 'Separate decimal-comma values with ;',
    link: 'No coordinates found in this link',
    directions: 'A directions link has several places. Copy one place’s link',
    lone: 'Add a space after the comma, or use ; between decimal-comma values',
});

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const fail = (message: string): ParseResult => ({ kind: 'error', message });

// Map a raw latitude/longitude pair through the range rules. `markedAxes`
// means letters fixed which value is which, so no swap is considered.
function point(first: number, second: number, markedAxes: boolean): ParseResult {
    let lat = first, lon = second, swapped = false;
    if (!markedAxes && Math.abs(first) > 90 && Math.abs(first) <= 180 && Math.abs(second) <= 90) {
        lat = second; lon = first; swapped = true;
    }
    if (!Number.isFinite(lat) || Math.abs(lat) > 90) return fail(PARSE_MESSAGES.latitude);
    if (!Number.isFinite(lon) || Math.abs(lon) > 180) return fail(PARSE_MESSAGES.longitude);
    if (Math.abs(lat) > MAP_MAX_LATITUDE) return fail(PARSE_MESSAGES.coverage);
    return { kind: 'point', lat: lat === 0 ? 0 : lat, lon: lon === 0 ? 0 : lon, swapped };
}

function normalize(text: string): string {
    return text
        .replace(/[  -​  　]/g, ' ')
        .replace(/[−﹣－]/g, '-')
        .replace(/[º˚]/g, '°')
        .replace(/[′‘’´`]/g, "'")
        .replace(/[″“”]|''/g, '"')
        .trim()
        .replace(/^[([{]\s*(.*?)\s*[)\]}]$/s, '$1')
        .trim();
}

// A pair of plain decimal numbers. Returns null when the text is not a pair
// of bare numbers so the caller can report the most specific problem.
function decimalPair(text: string): ParseResult | null {
    if (text.includes(';')) {
        const parts = text.split(';').map(part => part.trim());
        if (parts.length !== 2) return null;
        const values = parts.map(part => {
            const commas = (part.match(/,/g) || []).length;
            if (commas > 1 || commas === 1 && part.includes('.')) return NaN;
            const value = part.replace(',', '.');
            return NUMBER.test(value) ? Number(value) : NaN;
        });
        return values.every(Number.isFinite) ? point(values[0], values[1], false) : null;
    }
    const spaced = text.split(/\s+/);
    if (spaced.length === 2 && spaced.every(token => /^[+-]?\d+,\d+$/.test(token))) {
        return point(Number(spaced[0].replace(',', '.')), Number(spaced[1].replace(',', '.')), false);
    }
    // "46,85" is a decimal-comma latitude as often as it is a pair.
    if (/^\d+,\d+$/.test(text)) return fail(PARSE_MESSAGES.lone);
    const tokens = text.split(/[\s,]+/).filter(Boolean);
    if (!tokens.every(token => NUMBER.test(token))) return null;
    if (tokens.length === 2) return point(Number(tokens[0]), Number(tokens[1]), false);
    if (tokens.length < 2) return fail(PARSE_MESSAGES.pair);
    if (tokens.length === 4 && !text.includes('.') && /\d,\d/.test(text)) return fail(PARSE_MESSAGES.comma);
    return fail(PARSE_MESSAGES.grouping);
}

interface Component { value: number; raw: string; mark: '' | '°' | "'" | '"' }
interface Group { letter: string; components: Component[] }

// Degrees, minutes and seconds for one axis. Returns a signed decimal value
// or an error message.
function groupValue(group: Group): number | string {
    const parts = group.components;
    if (!parts.length || parts.length > 3) return PARSE_MESSAGES.pair;
    const order = ['°', "'", '"'];
    // Unmarked components take the next unit after the previous one.
    const slots: number[] = [];
    for (const part of parts) {
        const previous = slots.at(-1) ?? -1, next = part.mark ? order.indexOf(part.mark) : previous + 1;
        if (next <= previous || next > 2) return PARSE_MESSAGES.pair;
        slots.push(next);
    }
    if (slots[0] !== 0) return PARSE_MESSAGES.pair;
    for (let i = 0; i < parts.length; i++) {
        if (i > 0 && /^[+-]/.test(parts[i].raw)) return PARSE_MESSAGES.pair;
        if (i < parts.length - 1 && parts[i].raw.includes('.')) return PARSE_MESSAGES.pair;
        if (i > 0 && parts[i].value >= 60) return PARSE_MESSAGES.sixty;
    }
    const negative = parts[0].raw.startsWith('-');
    let magnitude = Math.abs(parts[0].value);
    for (let i = 1; i < parts.length; i++) magnitude += parts[i].value / (slots[i] === 1 ? 60 : 3600);
    const letter = group.letter;
    if (negative && (letter === 'N' || letter === 'E')) return PARSE_MESSAGES.sign;
    return negative || letter === 'S' || letter === 'W' ? -magnitude : magnitude;
}

// Hemisphere letters and/or degree marks. Returns null when neither is present.
function markedPair(text: string): ParseResult | null {
    const upper = text.toUpperCase();
    const hasLetters = /[NSEW]/.test(upper), hasMarks = /[°'"]/.test(text);
    if (!hasLetters && !hasMarks) return null;
    const tokenPattern = /([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*([°'"]?)|([NSEW])|([\s,;/]+)|(.)/gy;
    const tokens: ({ kind: 'number'; component: Component } | { kind: 'letter'; letter: string } | { kind: 'separator'; hard: boolean })[] = [];
    for (const match of upper.matchAll(tokenPattern)) {
        if (match[5] !== undefined) return fail(PARSE_MESSAGES.pair);
        if (match[1] !== undefined) tokens.push({ kind: 'number', component: { value: Number(match[1]), raw: match[1], mark: match[2] as Component['mark'] } });
        else if (match[3] !== undefined) tokens.push({ kind: 'letter', letter: match[3] });
        else tokens.push({ kind: 'separator', hard: /[,;/]/.test(match[4]) });
    }
    const groups: Group[] = [];
    if (hasLetters) {
        const prefix = tokens.find(token => token.kind !== 'separator')?.kind === 'letter';
        let current: Group = { letter: '', components: [] };
        for (const token of tokens) {
            if (token.kind === 'separator') continue;
            if (token.kind === 'letter') {
                if (prefix) {
                    if (current.letter || current.components.length) groups.push(current);
                    current = { letter: token.letter, components: [] };
                } else {
                    if (!current.components.length || current.letter) return fail(PARSE_MESSAGES.pair);
                    current.letter = token.letter; groups.push(current); current = { letter: '', components: [] };
                }
            } else current.components.push(token.component);
        }
        if (current.letter || current.components.length) groups.push(current);
        if (groups.some(group => !group.letter)) return fail(PARSE_MESSAGES.mark);
    } else {
        // Marks only: a degree mark or a hard separator starts the next axis.
        let current: Group = { letter: '', components: [] };
        for (const token of tokens) {
            if (token.kind === 'letter') continue;
            if (token.kind === 'separator') {
                if (token.hard && current.components.length) { groups.push(current); current = { letter: '', components: [] }; }
                continue;
            }
            if (token.component.mark === '°' && current.components.length) { groups.push(current); current = { letter: '', components: [] }; }
            current.components.push(token.component);
        }
        if (current.components.length) groups.push(current);
    }
    if (groups.length !== 2) return fail(groups.length < 2 ? PARSE_MESSAGES.pair : PARSE_MESSAGES.grouping);
    const values = groups.map(groupValue);
    const error = values.find(value => typeof value === 'string');
    if (error !== undefined) return fail(error as string);
    if (!hasLetters) return point(values[0] as number, values[1] as number, false);
    const latitude = groups.filter(group => group.letter === 'N' || group.letter === 'S');
    if (latitude.length !== 1) return fail(PARSE_MESSAGES.axes);
    const latIndex = groups.indexOf(latitude[0]);
    return point(values[latIndex] as number, values[1 - latIndex] as number, true);
}

const pairFrom = (value: string | null | undefined, separator = /[,\s]+/): ParseResult | null => {
    if (!value) return null;
    const parts = value.trim().split(separator).filter(Boolean);
    if (parts.length < 2 || !NUMBER.test(parts[0]) || !NUMBER.test(parts[1])) return null;
    return point(Number(parts[0]), Number(parts[1]), true);
};

// Coordinates inside a map link. A link's zoom is ignored.
function linkPair(text: string): ParseResult | null {
    if (/^geo:/i.test(text)) {
        return pairFrom(text.slice(4).split(/[;?]/)[0], /,/) || fail(PARSE_MESSAGES.link);
    }
    // A link pasted without its scheme ("www.google.com/maps/@…"). The last
    // host label must be a real top-level domain, or "46.85N/121.76W" reads
    // as host "46.85N".
    const href = /^https?:\/\//i.test(text) ? text
        : /^(?:[a-z0-9-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)\/\S*$/i.test(text) ? `https://${text}` : null;
    if (!href) return null;
    let url: URL, full: string;
    try { url = new URL(href); full = decodeURIComponent(url.href); } catch { return fail(PARSE_MESSAGES.link); }
    // Google's data parameter names the selected place; '@' is only the view.
    const place = [...full.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)].at(-1);
    if (place) return point(Number(place[1]), Number(place[2]), true);
    const params = url.searchParams;
    const mlat = params.get('mlat'), mlon = params.get('mlon');
    if (mlat !== null && mlon !== null) return pairFrom(`${mlat},${mlon}`) || fail(PARSE_MESSAGES.link);
    const cy = params.get('cy'), cx = params.get('cx');
    if (cy !== null && cx !== null) return pairFrom(`${cy},${cx}`) || fail(PARSE_MESSAGES.link);
    // '@' is only where a map view was centered. On a directions link it is
    // somewhere between the stops, so it is never read as the place.
    if (/\/maps\/dir\//i.test(url.pathname)) return fail(PARSE_MESSAGES.directions);
    const view = full.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (view) return point(Number(view[1]), Number(view[2]), true);
    const hash = url.hash.match(/map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/);
    if (hash) return point(Number(hash[1]), Number(hash[2]), true);
    for (const name of ['q', 'query', 'll', 'center', 'destination']) {
        const value = params.get(name)?.replace(/^loc:/i, '');
        if (!value) continue;
        const parsed = parseText(value);
        if (parsed.kind === 'point') return parsed;
    }
    return fail(PARSE_MESSAGES.link);
}

function parseText(raw: string): ParseResult {
    const text = normalize(raw);
    if (!text) return { kind: 'empty' };
    return linkPair(text) || markedPair(text) || decimalPair(text) || fail(PARSE_MESSAGES.pair);
}

export function parseCoordinates(input: unknown): ParseResult {
    if (typeof input !== 'string') return { kind: 'empty' };
    // A paste far longer than any coordinate or map link is not one.
    if (input.length > 2048) return fail(PARSE_MESSAGES.pair);
    return parseText(input);
}

// Re-check a point that crossed a message boundary against the same rules.
export function validPoint(lat: unknown, lon: unknown): { lat: number; lon: number } | null {
    if (typeof lat !== 'number' || typeof lon !== 'number') return null;
    const result = point(lat, lon, true);
    return result.kind === 'point' ? { lat: result.lat, lon: result.lon } : null;
}

const hemisphere = (value: number, positive: string, negative: string) => `${Math.abs(value).toFixed(5)}° ${value < 0 ? negative : positive}`;
export function formatPoint(lat: number, lon: number): string {
    return `${hemisphere(lat, 'N', 'S')}, ${hemisphere(lon, 'E', 'W')}`;
}

// What the interpretation line under the input shows.
export function describeParse(result: ParseResult): { text: string; invalid: boolean } {
    if (result.kind === 'empty') return { text: '', invalid: false };
    if (result.kind === 'error') return { text: result.message, invalid: true };
    const reading = formatPoint(result.lat, result.lon);
    return { text: result.swapped ? `Read as ${reading} (longitude was first)` : reading, invalid: false };
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export interface SummitOffset { readonly meters: number; readonly bearing: number; readonly compass: typeof COMPASS[number] }

// Great-circle distance and initial bearing from the summit to the point.
export function summitOffset(summit: { lat: number; lon: number }, target: { lat: number; lon: number }): SummitOffset {
    const meters = gpxMetrics.distanceM(summit, target);
    const rad = gpxMetrics.toRad, phi1 = rad(summit.lat), phi2 = rad(target.lat);
    const delta = rad(gpxMetrics.normalizeLonDelta(target.lon - summit.lon));
    const y = Math.sin(delta) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(delta);
    const bearing = ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
    return { meters, bearing, compass: COMPASS[Math.round(bearing / 45) % 8] };
}

const grouped = (value: number, digits: number) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
// "2.1 km NE of the summit"; within 30 m, "At the summit".
export function describeOffset(offset: SummitOffset, system: 'metric' | 'imperial'): string {
    if (offset.meters < 30) return 'At the summit';
    let distance: string;
    // Round first, then pick the unit, so 996 m reads "1.0 km", not "1000 m".
    if (system === 'metric') {
        const meters = Math.round(offset.meters / 10) * 10, km = offset.meters / 1000;
        distance = meters < 1000 ? `${meters} m` : `${grouped(km, km < 99.95 ? 1 : 0)} km`;
    } else {
        const miles = units.milesFromMeters(offset.meters);
        distance = miles < 0.095 ? `${Math.round(units.feetFromMeters(offset.meters) / 10) * 10} ft`
            : `${grouped(miles, miles < 99.95 ? 1 : 0)} mi`;
    }
    return `${distance} ${offset.compass} of the summit`;
}
