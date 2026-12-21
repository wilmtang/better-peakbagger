// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { requestDeadline } from '../net/request-deadline.ts';
import { cancelResponseBody, rateLimitError } from '../net/rate-limit.ts';
import { temporaryHttpStatus } from '../net/retry-transient.ts';
import type { Patch } from './slope-grid.ts';

const byteLimit = 1024 * 1024;
const invalid = () => new Error('Invalid elevation tile');

const crc = Uint32Array.from({length: 256}, (_, byte) => {
    for (let i = 0; i < 8; i++) byte = (byte >>> 1) ^ (byte & 1 ? 0xedb88320 : 0);
    return byte;
});

// Accept only the single-frame native encodings served by the two sources.
// Reject large or animated images before asking a browser to allocate pixels.
export function validateSlopeImage(bytes: Uint8Array, size: Patch['size']) {
    if (bytes.length > byteLimit || bytes.length < 26) throw invalid();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if (size === 512) {
        const length = view.getUint32(16, true);
        if (view.getUint32(0) !== 0x52494646 || view.getUint32(4, true) + 8 !== bytes.length
            || view.getUint32(8) !== 0x57454250 || view.getUint32(12) !== 0x5650384c
            || length < 6 || 20 + length + length % 2 !== bytes.length || bytes[20] !== 47) throw invalid();
        const bits = view.getUint32(21, true);
        if ((bits & 0x3fff) !== 511 || ((bits >>> 14) & 0x3fff) !== 511 || bits >>> 29) throw invalid();
        return;
    }
    if (bytes.length < 57 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a
        || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 || view.getUint32(16) !== 256
        || view.getUint32(20) !== 256 || bytes[24] !== 8 || ![2, 6].includes(bytes[25])
        || bytes[26] || bytes[27] || bytes[28]) throw invalid();
    let image = false;
    for (let i = 8; i + 12 <= bytes.length;) {
        const n = view.getUint32(i), type = view.getUint32(i + 4);
        if (i + 12 + n > bytes.length) throw invalid();
        let checksum = 0xffffffff;
        for (let k = i + 4; k < i + 8 + n; k++) checksum = crc[(checksum ^ bytes[k]) & 255] ^ (checksum >>> 8);
        if ((~checksum >>> 0) !== view.getUint32(i + 8 + n)) throw invalid();
        i += 12 + n;
        if (i === 33) continue; // IHDR was checked above.
        if (type === 0x49454e44 && !n && image && i === bytes.length) return;
        if (type !== 0x49444154) throw invalid();
        image ||= n > 0;
    }
    throw invalid();
}

export async function readSlopeImage(patch: Patch, signal: AbortSignal, fetchImpl = globalThis.fetch) {
    signal.throwIfAborted();
    const deadline = requestDeadline.createRequestDeadline();
    const stop = () => deadline.abort();
    signal.addEventListener('abort', stop, {once: true});
    let response: Response | undefined, bitmap: ImageBitmap | undefined;
    try {
        const {url, size} = patch;
        response = await deadline.run(fetchImpl(url, {
            signal: deadline.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        }));
        if (response.status === 429) throw rateLimitError('Elevation service', response);
        if (!response.ok) throw Object.assign(new Error('Elevation request failed'), {
            status: response.status, transient: temporaryHttpStatus(response.status),
        });
        const type = size === 256 ? 'image/png' : 'image/webp';
        if (response.headers.get('content-type')?.split(';')[0] !== type || !response.body
            || Number(response.headers.get('content-length')) > byteLimit) throw invalid();
        const reader = response.body.getReader(), buffer = new Uint8Array(byteLimit);
        let length = 0;
        try {
            while (true) {
                const {done, value} = await deadline.run(reader.read());
                if (done) break;
                signal.throwIfAborted();
                length += value.length;
                if (length > byteLimit) throw invalid();
                buffer.set(value, length - value.length);
            }
        } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
        const bytes = buffer.subarray(0, length);
        validateSlopeImage(bytes, size);
        const blob = new Blob([bytes], {type});
        signal.throwIfAborted();
        bitmap = await deadline.run(createImageBitmap(blob, {colorSpaceConversion: 'none', premultiplyAlpha: 'none'}).then(image => {
            if (deadline.expired || signal.aborted) { image.close(); throw new DOMException('Cancelled', 'AbortError'); }
            return image;
        }));
        if (!bitmap || bitmap.width !== size || bitmap.height !== size) throw invalid();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const context = canvas.getContext('2d', {willReadFrequently: true});
        if (!context) throw invalid();
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, size, size).data;
    } finally {
        bitmap?.close();
        cancelResponseBody(response);
        signal.removeEventListener('abort', stop);
        deadline.clear();
    }
}
