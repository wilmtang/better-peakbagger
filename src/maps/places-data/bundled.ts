// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The extension package is the snapshot boundary. Keep the large tables as
// bytes in a dedicated worker and materialize only candidates for this query.
import { PLACE_ABBREVIATIONS, PLACE_NORMALIZATION_SHA256, QUERY_SYNONYMS, isUnspaced, placeKey, placeWords } from '../place-normalize.ts';
import { inBounds, placeDistance, PLACE_SEARCH_LIMIT, type NamedPlace, type PlacePoint } from '../standalone/place-search-model.ts';
import type { PlaceRequest } from '../standalone/place-search-online.ts';
import { byteReader, decodeUtf8, fail, hex } from './binary.ts';
import { COORDINATE_SCALE, ELEVATION_OFFSET, PLACE_DATA_KINDS } from './format.ts';
import { gunzipBounded } from './gzip.ts';
import dataset from './bundled/dataset.json' with { type: 'json' };

type Table = keyof typeof dataset.files;
type Area = [country: string, state: string, postal: string, county: string, terms: string];
type Candidate = { index: number; match: NamedPlace['match']; distance: number; importance: number; height: number };
export type PlaceResults = { date: string; rows: NamedPlace[]; truncated: boolean };

export async function loadBundledPlaces(read: (name: Table, bytes: number) => Promise<Uint8Array<ArrayBuffer>>) {
    if (dataset.format !== 1 || dataset.normalization !== PLACE_NORMALIZATION_SHA256) fail('Stale place data');
    async function load(name: Table) {
        const file = dataset.files[name];
        const data = await read(name, file.bytes);
        if (data.length !== file.bytes || hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data))) !== file.sha256) {
            fail('Incorrect place data');
        }
        return gunzipBounded(data, file.raw, true);
    }
    // Stagger the two large inflations to limit peak memory on a cold search.
    const [rows, index, areas] = await Promise.all([load('rows'), load('index'), load('areas')]);
    const names = await load('names');
    return createIndex(rows, names, index, JSON.parse(decodeUtf8(areas)));
}

function createIndex(rows: Uint8Array, names: Uint8Array, index: Uint8Array, areas: Area[]) {
    // Fixed-width, big-endian columns, in GeoNames ID order. Offsets are
    // reconstructed from the more compressible length column once per worker.
    const n = dataset.places;
    if (rows.length !== 19 * n || areas.length !== dataset.localities) fail('Wrong place count');
    const view = new DataView(rows.buffer, rows.byteOffset, rows.byteLength);
    const id = (i: number) => view.getUint32(i * 4);
    const point = (i: number) => {
        const start = 4 * n + i * 6;
        const fixed = (p: number) => (view.getUint32(p) >>> 8) / COORDINATE_SCALE;
        return { lat: fixed(start) * 180 - 90, lon: fixed(start + 3) * 360 - 180 };
    };
    const kind = (i: number) => PLACE_DATA_KINDS[rows[10 * n + i]!];
    const height = (i: number) => view.getUint16(11 * n + 2 * i);
    const area = (i: number) => view.getUint16(13 * n + 2 * i);
    const notability = (i: number) => view.getUint16(15 * n + 2 * i);
    const offsets = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i]! + view.getUint16(17 * n + 2 * i);
    if (offsets[n] !== names.length) fail('Incomplete place names');
    const labels = (i: number) => decodeUtf8(names.subarray(offsets[i], offsets[i + 1])).split('\t');

    // A key points at a delta-coded list of places, never a truncated preview.
    const keys: string[] = [];
    const starts = new Uint32Array(dataset.keys), ends = new Uint32Array(dataset.keys);
    const reader = byteReader(index);
    for (let i = 0; i < dataset.keys; i++) {
        keys.push(reader.text());
        const bytes = reader.varint();
        starts[i] = reader.offset;
        reader.bytes(bytes);
        ends[i] = reader.offset;
    }
    if (reader.remaining) fail('Trailing place index data');

    function listsFor(word: string) {
        const prefix = placeKey(word);
        let lo = 0, hi = keys.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (keys[mid]! < prefix) lo = mid + 1;
            else hi = mid;
        }
        const lists: number[] = [];
        while (keys[lo]?.startsWith(prefix)) lists.push(lo++);
        return lists;
    }

    function hit({ index: i, match }: Candidate): NamedPlace {
        const [near, peak, name] = labels(i);
        const [country, state, postal, county] = areas[area(i)]!;
        const locality = [near ? 'near ' + near : county, postal || state, postal ? '' : country].filter(Boolean).join(', ');
        return { key: 'geo-' + id(i), name: name!, kind: kind(i)!, point: point(i), locality: locality || null,
            elevation: height(i) ? height(i) - ELEVATION_OFFSET : null, match,
            source: { kind: 'geonames', id: id(i), date: dataset.date, peakbaggerId: peak ? Number(peak) : null } };
    }

    return async ({ name, locality, type, bounds }: PlaceRequest, bias: PlacePoint | null,
        cancelled?: () => boolean): Promise<PlaceResults> => {
        // Let a newer edit interrupt common prefixes before they block the next result.
        async function checkpoint() {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            if (cancelled?.()) throw new Error('Superseded query');
        }
        const words = placeWords(name, 'query');
        const last = words.at(-1);
        const variants = last ? [...new Set([last, PLACE_ABBREVIATIONS[last], QUERY_SYNONYMS[last]].filter(Boolean))] : [];
        const leading = words.slice(0, -1);
        const exact = words.join(' ');
        const expanded = placeWords(name).join(' ');
        const clauses = (locality ?? '').split(',').map(part => placeWords(part, 'locality'));
        const near = clauses.find(parts => parts[0] === 'near' && parts.length > 1);
        const qualifier = clauses.filter(parts => parts !== near).flat();
        const allowed = qualifier.length ? areas.map(parts => qualifier.every(term => (' ' + parts[4] + ' ').includes(' ' + term + ' '))) : null;
        const best: Candidate[] = [];
        let count = 0;
        function consider(i: number) {
            if (type && kind(i) !== type || allowed && !allowed[area(i)!]) return;
            if (bounds && !inBounds(point(i), bounds)) return;
            if (near && placeWords(labels(i)[0]!, 'locality').join(' ') !== near.slice(1).join(' ')) return;
            let match: NamedPlace['match'] | null = last ? null : 2;
            if (last) {
                const spellings = labels(i);
                for (let j = 2; j < spellings.length; j++) {
                    const tokens = placeWords(spellings[j]!);
                    const matches = (word: string) => tokens.some(token => token.startsWith(word)
                        || token.includes(word) && isUnspaced(token));
                    const normalized = tokens.join(' ');
                    const score = normalized === exact || normalized === expanded ? j === 2 ? 0 : 1
                        : leading.every(matches) && variants.some(matches) ? j === 2 ? 2 : 3 : null;
                    if (score !== null && (match === null || score < match)) match = score;
                    if (match === 0) break;
                }
            }
            if (match === null) return;
            count++;
            const candidate = { index: i, match, distance: bias ? placeDistance(point(i), bias) : 0,
                importance: notability(i), height: height(i) };
            if (best.length === PLACE_SEARCH_LIMIT && compare(candidate, best[best.length - 1]!) >= 0) return;
            best.push(candidate);
            best.sort(compare);
            if (best.length > PLACE_SEARCH_LIMIT) best.pop();
        }

        if (last) {
            // Every match must contain each query word in one spelling. Use
            // the cheapest word, then check the entire spelling above.
            const choices = [...leading.map(listsFor), [...new Set(variants.flatMap(listsFor))]];
            const size = (lists: number[]) => lists.reduce((sum, k) => sum + ends[k]! - starts[k]!, 0);
            const lists = choices.sort((a, b) => size(a) - size(b))[0]!;
            let visited = 0;
            const seen = lists.length > 1 ? new Uint8Array(n) : null;
            for (const key of lists) {
                const entries = byteReader(index.subarray(starts[key], ends[key]));
                let i = -1;
                while (entries.remaining) {
                    const step = entries.varint();
                    i += step;
                    if (!step || i >= n) fail('Invalid place index');
                    if (seen?.[i]) continue;
                    if (seen) seen[i] = 1;
                    if (cancelled && ++visited % 4096 === 0) await checkpoint();
                    consider(i);
                }
            }
        } else if (!name && type && (bounds || allowed || near)) {
            // A category in the visible area needs no name or prefix.
            for (let i = 0; i < n; i++) {
                if (cancelled && i && i % 65536 === 0) await checkpoint();
                consider(i);
            }
        }
        return { date: dataset.date, rows: best.map(hit), truncated: count > PLACE_SEARCH_LIMIT };
    };
}

function compare(a: Candidate, b: Candidate) {
    return (a.match >> 1) - (b.match >> 1) || a.distance - b.distance || b.importance - a.importance
        || a.match - b.match || b.height - a.height || a.index - b.index;
}
