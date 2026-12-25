// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { crc32, deflateSync } from 'node:zlib';

// A steep sawtooth stays within realistic elevations and yields a purple interior.
export function steepTerrain() {
    const pixels = Buffer.alloc(256*256*4);
    for (let i = 0; i < 65536; i++) {
        pixels.writeUInt16BE(32768 + (i % 64) * 80, i*4);
        pixels[i*4+3] = 255;
    }
    return pixels;
}

export function slopePng(pixels: Uint8Array) {
    if (pixels.length !== 256 * 256 * 4) throw new Error('Expected 256px RGBA');
    const chunk = (type: string, data: Buffer) => {
        const value = Buffer.alloc(data.length + 12);
        value.writeUInt32BE(data.length);
        value.write(type, 4);
        data.copy(value, 8);
        value.writeUInt32BE(crc32(value.subarray(4, -4)), value.length - 4);
        return value;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(256); header.writeUInt32BE(256, 4);
    header[8] = 8; header[9] = 6;
    const rows = Buffer.alloc(256 * 1025);
    for (let y = 0; y < 256; y++) rows.set(pixels.subarray(y * 1024, (y + 1) * 1024), y * 1025 + 1);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
        chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
