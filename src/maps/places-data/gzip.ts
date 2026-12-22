// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Bounded gzip decoding: GitHub Pages serves .bin.gz files without
// Content-Encoding, so the client decompresses them itself and stops at the
// format's size limit instead of trusting the stream.

import { fail } from './binary.ts';

export async function gunzipBounded(data: Uint8Array, limit: number, exactSize = false): Promise<Uint8Array> {
    if (data.length < 18 || data[0] !== 0x1f || data[1] !== 0x8b) fail('Not gzip data');
    const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const buffer = exactSize ? new Uint8Array(limit) : null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > limit) {
                await reader.cancel();
                fail('Decompressed place data exceeds its limit');
            }
            if (buffer) buffer.set(value, total - value.length);
            else chunks.push(value);
        }
    } catch (error) {
        if (error instanceof Error && error.name === 'PlaceDataError') throw error;
        fail('Corrupt gzip data');
    }
    if (buffer) {
        if (total !== limit) fail('Incomplete place data');
        return buffer;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
}
