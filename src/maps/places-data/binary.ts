// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A bounded reader for the place-data files (format 1). Every count and
// length is checked against the bytes that remain, so a hostile file fails
// with PlaceDataError instead of allocating or looping without bound.

export class PlaceDataError extends Error {
    override name = 'PlaceDataError';
}

export const fail = (message: string): never => { throw new PlaceDataError(message); };

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const decodeUtf8 = (bytes: Uint8Array) => {
    try { return utf8.decode(bytes); } catch { return fail('Invalid UTF-8'); }
};

export interface ByteReader {
    readonly offset: number;
    readonly remaining: number;
    u8(): number;
    varint(): number;
    bytes(length: number): Uint8Array;
    // A count of items that each take at least `minimum` bytes.
    count(minimum?: number): number;
    text(): string;
}

export function byteReader(data: Uint8Array): ByteReader {
    let offset = 0;
    const need = (length: number) => { if (length > data.length - offset) fail('Truncated place data'); };
    const reader: ByteReader = {
        get offset() { return offset; },
        get remaining() { return data.length - offset; },
        u8() { need(1); return data[offset++]!; },
        // Unsigned LEB128 up to 2^53 - 1, at most 8 bytes, no redundant trailing zero byte.
        varint() {
            let value = 0, scale = 1;
            for (let index = 0; index < 8; index++) {
                const byte = reader.u8();
                value += (byte & 0x7f) * scale;
                if (!(byte & 0x80)) {
                    if (index > 0 && byte === 0) fail('Overlong varint');
                    if (!Number.isSafeInteger(value)) fail('Varint out of range');
                    return value;
                }
                scale *= 128;
            }
            return fail('Varint too long');
        },
        bytes(length) { need(length); const out = data.subarray(offset, offset + length); offset += length; return out; },
        count(minimum = 1) {
            const value = reader.varint();
            if (value * minimum > reader.remaining) fail('Count exceeds the data');
            return value;
        },
        text() { return decodeUtf8(reader.bytes(reader.varint())); },
    };
    return reader;
}

// Front-coded byte strings: u8 shared prefix length, varint suffix length, suffix.
export function frontCoded(reader: ByteReader, order: 'strict' | 'sorted', maxBytes = 1024): Uint8Array[] {
    const total = reader.count(2);
    const out: Uint8Array[] = [];
    let previous = new Uint8Array(0);
    for (let index = 0; index < total; index++) {
        const shared = reader.u8();
        if (shared > previous.length) fail('Front coding shares more than the previous item');
        const suffix = reader.bytes(reader.varint());
        if (shared + suffix.length > maxBytes) fail('Front-coded item too long');
        const item = new Uint8Array(shared + suffix.length);
        item.set(previous.subarray(0, shared));
        item.set(suffix, shared);
        if (index) {
            const order_ = compareBytes(previous, item);
            if (order_ > 0 || order === 'strict' && order_ === 0) fail('Front-coded items out of order');
        }
        out.push(item);
        previous = item;
    }
    return out;
}

export function compareBytes(left: Uint8Array, right: Uint8Array) {
    const length = Math.min(left.length, right.length);
    for (let index = 0; index < length; index++) if (left[index] !== right[index]) return left[index]! - right[index]!;
    return left.length - right.length;
}

export const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
export const fromHex = (value: string): Uint8Array => {
    if (!/^(?:[0-9a-f]{2})*$/.test(value)) fail('Invalid hex');
    return Uint8Array.from(value.match(/../g) ?? [], pair => parseInt(pair, 16));
};
