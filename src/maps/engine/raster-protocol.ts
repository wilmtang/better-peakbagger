// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Catalog raster tiles through MapLibre's protocol API instead of its image
// loader: no cookies, no referrer, no redirects, a deadline, cancellation, and
// a readable Retry-After (MapLibre's own tile errors drop response headers).

import { rasterById, catalogMatch, type RasterBasemap } from '../catalog/basemaps.ts';
import { requestDeadline } from '../../net/request-deadline.ts';
import { cancelResponseBody, rateLimitError } from '../../net/rate-limit.ts';

export const RASTER_PROTOCOL = 'bpb-raster';
const prefix = `${RASTER_PROTOCOL}://`;
const MAX_TILE_BYTES = 4 * 1024 * 1024;

// The source template a map gives MapLibre for a catalog raster.
export const rasterSourceTemplate = (entry: RasterBasemap) => `${prefix}${entry.id}/{z}/{x}/{y}`;

// bpb-raster://<id>/<z>/<x>/<y> → the provider URL, or null.
export function rasterProviderUrl(url: unknown): { entry: RasterBasemap; url: string } | null {
    if (typeof url !== 'string' || !url.startsWith(prefix)) return null;
    const match = /^([A-Z0-9_]{2,32})\/(\d{1,2})\/(\d{1,8})\/(\d{1,8})$/.exec(url.slice(prefix.length));
    const entry = match && rasterById(match[1]);
    if (!match || !entry) return null;
    const [z, x, y] = [Number(match[2]), Number(match[3]), Number(match[4])];
    if (z > 24 || x >= 2 ** z || y >= 2 ** z) return null;
    const real = entry.tiles.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    return { entry, url: real };
}

export interface RasterRequestParameters { url?: string }
export interface RasterRequestOptions {
    fetch?: typeof globalThis.fetch;
    onRateLimit?: (entry: RasterBasemap, error: Error & { retryAt?: number | null }) => void;
    timeoutMs?: number;
}

export function createRasterRequest({ fetch = globalThis.fetch, onRateLimit = () => {}, timeoutMs = 15000 }: RasterRequestOptions = {}) {
    return async (parameters: RasterRequestParameters, controller: AbortController) => {
        const target = rasterProviderUrl(parameters.url);
        if (!target) throw new Error('Unapproved raster tile.');
        const { entry, url } = target;
        const deadline = requestDeadline.createRequestDeadline(timeoutMs), signal = controller.signal;
        let response: Response | undefined, rejectAbort!: (reason: Error) => void;
        const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
        const abort = () => { deadline.abort(); rejectAbort(Object.assign(new Error('Raster request cancelled.'), { name: 'AbortError' })); };
        signal.addEventListener('abort', abort, { once: true });
        const run = <T>(promise: Promise<T>) => deadline.run(Promise.race([promise, aborted])) as Promise<T>;
        try {
            if (signal.aborted) throw Object.assign(new Error('Raster request cancelled.'), { name: 'AbortError' });
            response = await run(fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: deadline.signal }));
            if (response.status === 429) {
                const error = rateLimitError(entry.provider, response);
                error.retryAt ??= Date.now() + 300000;
                onRateLimit(entry, error); throw error;
            }
            if (!response.ok) throw Object.assign(new Error(`Raster tile unavailable (${response.status}).`), { status: response.status, url });
            if (response.url && catalogMatch(response.url)?.id !== entry.id) throw new Error('Unapproved raster tile response.');
            if (Number(response.headers.get('content-length')) > MAX_TILE_BYTES) throw new Error('Raster tile too large.');
            const data = await run(response.arrayBuffer());
            if (data.byteLength > MAX_TILE_BYTES) throw new Error('Raster tile too large.');
            return { data, cacheControl: response.headers.get('cache-control'), expires: response.headers.get('expires') };
        } finally {
            signal.removeEventListener('abort', abort); cancelResponseBody(response); deadline.clear();
        }
    };
}
