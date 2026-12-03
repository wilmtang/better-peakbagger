// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Rows of a bucket or an offline pack (FORMAT.md, "Rows").

import { placeWords } from '../place-normalize.ts';
import { byteReader, decodeUtf8, fail, frontCoded } from './binary.ts';
import { COORDINATE_SCALE, ELEVATION_OFFSET, MAGIC, PLACE_DATA_FORMAT, PLACE_DATA_KINDS } from './format.ts';

export type PlaceDataKind = typeof PLACE_DATA_KINDS[number];

export interface PlaceLocality {
    country: string;
    countryCode: string;
    admin1: string;
    // US state postal code; empty elsewhere.
    postal: string;
    admin2: string;
    // Normalized words of every part, for qualifier matching.
    words: ReadonlySet<string>;
}

export interface PlaceRow {
    // The searchable spelling this row was indexed under, and its words.
    name: string;
    words: readonly string[];
    // The place's preferred name.
    display: string;
    canonical: boolean;
    kind: PlaceDataKind;
    lat: number;
    lon: number;
    elevation: number | null;
    geonamesId: number;
    peakbaggerId: number | null;
    // A nearby town that tells same-named places apart.
    near: string | null;
    locality: PlaceLocality;
    // GeoNames alternate-name count, a notability proxy.
    notability: number;
}

const unzigzag = (value: number) => value % 2 ? -(value + 1) / 2 : value / 2;
const fixed24 = (bytes: Uint8Array, low: number, span: number) =>
    low + (bytes[0]! * 65536 + bytes[1]! * 256 + bytes[2]!) / COORDINATE_SCALE * span;
const rounded = (value: number) => Math.round(value * 1e6) / 1e6;

// Decode a payload: magic, format, string table, localities, then row columns.
export function decodeRows(payload: Uint8Array, kind: 'bucket' | 'pack'): PlaceRow[] {
    const reader = byteReader(payload);
    if (decodeUtf8(reader.bytes(4)) !== MAGIC[kind]) fail(`Not a place ${kind}`);
    if (reader.u8() !== PLACE_DATA_FORMAT) fail('Unsupported place data format');
    const strings = Array.from({ length: reader.count(1) }, () => reader.text());
    const string = (index: number) => index === 0 ? '' : strings[index - 1] ?? fail('String index out of range');
    const localities = Array.from({ length: reader.count(5) }, (): PlaceLocality => {
        const [country, countryCode, admin1, postal, admin2] = Array.from({ length: 5 }, () => string(reader.varint())) as [string, string, string, string, string];
        const words = new Set([country, admin1, admin2, postal].flatMap(part => placeWords(part, 'locality')));
        if (countryCode) words.add(countryCode.toLowerCase());
        return { country, countryCode, admin1, postal, admin2, words };
    });
    const names = frontCoded(reader, 'sorted', 600).map(decodeUtf8);
    const total = names.length;
    const column = <T>(read: () => T) => Array.from({ length: total }, read);
    const display = column(() => reader.varint());
    const kinds = column(() => PLACE_DATA_KINDS[reader.u8()] ?? fail('Unknown place kind'));
    const points = column(() => [fixed24(reader.bytes(3), -90, 180), fixed24(reader.bytes(3), -180, 360)] as const);
    const elevations = column(() => reader.varint());
    const ids = column(() => reader.varint());
    const peakbagger = column(() => reader.varint());
    const near = column(() => reader.varint());
    const locality = column(() => localities[reader.varint()] ?? fail('Locality index out of range'));
    const notability = column(() => reader.varint());
    if (reader.remaining) fail('Trailing place data');
    return names.map((name, index): PlaceRow => {
        const [lat, lon] = points[index]!;
        const elevation = elevations[index]!;
        if (ids[index]! < 1) fail('Invalid GeoNames ID');
        return {
            name, words: placeWords(name), display: display[index] ? string(display[index]!) : name, canonical: !display[index],
            kind: kinds[index]!, lat: rounded(lat), lon: rounded(lon),
            elevation: elevation ? elevation - ELEVATION_OFFSET : null, geonamesId: ids[index]!,
            peakbaggerId: peakbagger[index] ? unzigzag(peakbagger[index]!) : null,
            near: near[index] ? string(near[index]!) : null, locality: locality[index]!, notability: notability[index]!,
        };
    });
}
