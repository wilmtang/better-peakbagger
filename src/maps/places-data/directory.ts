// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The per-version directory: generic words, each bucket's first key, size
// and truncated flag, and the split keys (FORMAT.md, "Directory").

import { PLACE_KEY_LENGTH } from '../place-normalize.ts';
import { byteReader, compareBytes, decodeUtf8, fail, frontCoded } from './binary.ts';
import { LIMITS, MAGIC, PLACE_DATA_FORMAT, SIZE_UNIT } from './format.ts';

export interface PlaceDirectory {
    generic: ReadonlySet<string>;
    firstKeys: readonly Uint8Array[];
    // Upper bound of each bucket file's size, in bytes.
    sizes: readonly number[];
    truncated: readonly boolean[];
    splits: ReadonlySet<string>;
}

const encoder = new TextEncoder();

export function decodeDirectory(payload: Uint8Array): PlaceDirectory {
    const reader = byteReader(payload);
    if (decodeUtf8(reader.bytes(4)) !== MAGIC.directory) fail('Not a place directory');
    if (reader.u8() !== PLACE_DATA_FORMAT) fail('Unsupported place data format');
    if (reader.varint() !== PLACE_KEY_LENGTH) fail('Directory key length differs from the normalization spec');
    const generic = new Set(frontCoded(reader, 'strict', LIMITS.keyBytes).map(decodeUtf8));
    const firstKeys = frontCoded(reader, 'strict', LIMITS.keyBytes);
    if (!firstKeys.length) fail('Directory lists no buckets');
    firstKeys.forEach(decodeUtf8);
    const sizes: number[] = [], truncated: boolean[] = [];
    for (let index = 0; index < firstKeys.length; index++) {
        const byte = reader.u8();
        if (!(byte & 0x7f)) fail('Bucket size is zero');
        sizes.push((byte & 0x7f) * SIZE_UNIT);
        truncated.push(!!(byte & 0x80));
    }
    const splits = new Set(frontCoded(reader, 'strict', LIMITS.keyBytes).map(decodeUtf8));
    if (reader.remaining) fail('Trailing directory data');
    return { generic, firstKeys, sizes, truncated, splits };
}

// The bucket whose key range holds `key`: the last bucket whose first key is
// at or before it in UTF-8 byte order.
export function bucketFor(directory: PlaceDirectory, key: string) {
    const target = encoder.encode(key);
    let low = 0, high = directory.firstKeys.length - 1;
    while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (compareBytes(directory.firstKeys[middle]!, target) <= 0) low = middle;
        else high = middle - 1;
    }
    return low;
}
