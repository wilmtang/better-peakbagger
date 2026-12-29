// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { BC_LAND_PERMISSION, bcLandTileUrl, landCoverage } from '../maps/canadian-land.ts';
import { tileBounds } from '../maps/map-overlay-providers.ts';
import { readBCTileCoordinates } from '../maps/bc-land-client.ts';
import { requestDeadline } from '../net/request-deadline.ts';
import { rateLimitError, cancelResponseBody } from '../net/rate-limit.ts';
import { temporaryHttpStatus } from '../net/retry-transient.ts';
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { createTileJobs, createTilePermission, MAX_TILE_JOBS, readTilePng, type TileSender, type TileSenderChecks } from './tile-broker.ts';

export type BCLandFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type BCLandSender = TileSender;

export interface BCLandRouteOptions extends TileSenderChecks {
    ext: typeof chrome;
    fetchImpl?: BCLandFetch;
}

export type BCLandTileResult =
    | { ok: true; image: string }
    | { ok: false; code?: string; retryAt?: number };

export function createBCLandRoutes({ ext, fetchImpl = globalThis.fetch, ...senders }: BCLandRouteOptions) {
    const broker = createTileJobs(senders), { jobs } = broker;
    const access = createTilePermission({ ext, permission: BC_LAND_PERMISSION, page: 'bc-land/access.html', isPeakbaggerSender: senders.isPeakbaggerSender });
    let retryAt = 0;
    const get = async (
        message: Record<string, unknown>,
        sender: BCLandSender,
    ): Promise<BCLandTileResult> => {
        const coordinates = readBCTileCoordinates(message.coordinates), id = broker.owner(message, sender);
        if (!id || !coordinates) return { ok: false, code: 'forbidden' };
        const bbox = tileBounds(coordinates);
        const latitude = (value: number): number => Math.atan(Math.sinh(value / 6378137)) * 180 / Math.PI;
        if (!landCoverage([
            bbox[0] / 20037508.342789244 * 180,
            latitude(bbox[1]),
            bbox[2] / 20037508.342789244 * 180,
            latitude(bbox[3]),
        ]).includes('bc')) return { ok: false, code: 'forbidden' };
        if (jobs.has(id) || jobs.size >= MAX_TILE_JOBS) return { ok: false, code: 'busy' };
        if (retryAt > Date.now()) return { ok: false, code: 'rate-limit', retryAt };
        const deadline = requestDeadline.createRequestDeadline();
        jobs.set(id, deadline);
        let response: Response | undefined;
        try {
            if (!await deadline.run(ext.permissions.contains(BC_LAND_PERMISSION))) {
                return { ok: false, code: 'bc-permission-required' };
            }
            if (deadline.signal?.aborted) return { ok: false };
            response = await deadline.run(fetchImpl(
                bcLandTileUrl(bbox, Schema.mapLandTypes(message.landTypes)),
                { signal: deadline.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' },
            ));
            if (response.status === 429) {
                // Retry-After can be absent or invalid. Share a local backoff
                // across tabs, and never let an older flight shorten it.
                retryAt = Math.max(retryAt, rateLimitError('BC maps', response).retryAt ?? Date.now() + 300000);
                return { ok: false, code: 'rate-limit', retryAt };
            }
            if (temporaryHttpStatus(response.status)) return { ok: false, code: 'temporary' };
            if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) return { ok: false };
            const image = await readTilePng(response, deadline, (width, height) => width === 256 && height === 256);
            return image ? { ok: true, image } : { ok: false };
        } catch (error) {
            const failure = error && typeof error === 'object' ? error as { name?: unknown } : null;
            return { ok: false, ...(failure?.name === 'TimeoutError' || error instanceof TypeError ? { code: 'temporary' } : {}) };
        } finally {
            cancelResponseBody(response);
            deadline.clear();
            jobs.delete(id);
        }
    };
    return {
        handlers: {
            BC_LAND_TILE_GET: get,
            BC_LAND_TILE_CANCEL: broker.cancel,
            BC_LAND_PERMISSION_REQUEST: access.request,
        },
        cancelTab(tabId: number): void { broker.cancelTab(tabId); access.forgetTab(tabId); },
    };
}
