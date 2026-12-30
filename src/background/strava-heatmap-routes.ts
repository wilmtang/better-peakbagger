// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { readStravaCoordinates, readStravaSport, STRAVA_PERMISSION, stravaTileUrl } from '../maps/strava-heatmap.ts';
import { requestDeadline } from '../net/request-deadline.ts';
import { cancelResponseBody, rateLimitError, readRetryAt } from '../net/rate-limit.ts';
import { temporaryHttpStatus } from '../net/retry-transient.ts';
import { createTileJobs, createTilePermission, MAX_TILE_JOBS, readTilePng, type TileSender, type TileSenderChecks } from './tile-broker.ts';

export const STRAVA_COOLDOWN_KEY = 'bpbStravaHeatmapRetryAtV1';
// One refusal answers for every tile of a view. It must lapse before anyone
// could open Strava's heatmap page and come back, because the return reloads.
// Quick repeat returns wait longer than this: STRAVA_RETURN_GAP_MS.
const SIGN_IN_PAUSE_MS = 2000;
// Readers of a deadline reject one 24 hours away or more. A longer wait is held
// for as long as they allow, never cut to the few minutes of a missing one.
const LONGEST_PAUSE_MS = 24 * 3600_000 - 1000;
function pauseUntil(response: Response): number {
    const now = Date.now(), asked = response.headers.get('retry-after')?.trim() ?? '';
    const wait = /^\d+$/.test(asked) ? Number(asked) * 1000 : Date.parse(asked) - now;
    return wait > LONGEST_PAUSE_MS ? now + LONGEST_PAUSE_MS : rateLimitError('Strava', response).retryAt ?? now + 300000;
}

export interface StravaHeatmapRouteOptions extends TileSenderChecks {
    ext: typeof chrome;
    /** Whether the experimental switch is on. Strava hears nothing while it is off. */
    enabled: () => Promise<boolean>;
    fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
}
export type StravaTileResult = { ok: true; image: string } | { ok: false; code?: string; retryAt?: number };

export function createStravaHeatmapRoutes({ ext, enabled, fetchImpl = globalThis.fetch, ...senders }: StravaHeatmapRouteOptions) {
    const broker = createTileJobs(senders), { jobs } = broker;
    const access = createTilePermission({ ext, permission: STRAVA_PERMISSION, page: 'strava-heatmap/access.html', isPeakbaggerSender: senders.isPeakbaggerSender });
    let retryAt = 0, signedOutUntil = 0, restored: Promise<void> | null = null;
    // These requests carry the user's Strava session, so a limit must outlive
    // the worker: a restart is no reason to press an account that was refused.
    const restore = () => restored ??= ext.storage.session.get(STRAVA_COOLDOWN_KEY).then(stored => {
        retryAt = Math.max(retryAt, readRetryAt(stored[STRAVA_COOLDOWN_KEY]) ?? 0);
    }, () => {});
    const refusal = (): StravaTileResult | null => retryAt > Date.now() ? { ok: false, code: 'rate-limit', retryAt }
        : signedOutUntil > Date.now() ? { ok: false, code: 'strava-sign-in-required' } : null;
    const get = async (message: Record<string, unknown>, sender: TileSender): Promise<StravaTileResult> => {
        const coordinates = readStravaCoordinates(message.coordinates), sport = readStravaSport(message.sport), id = broker.owner(message, sender);
        if (!id || !coordinates || !sport) return { ok: false, code: 'forbidden' };
        // The worker's cookies belong to the ordinary profile. Using them here
        // would tie private browsing to the user's Strava account.
        if (sender.tab?.incognito) return { ok: false, code: 'strava-private-window' };
        if (jobs.has(id) || jobs.size >= MAX_TILE_JOBS) return { ok: false, code: 'busy' };
        const deadline = requestDeadline.createRequestDeadline();
        jobs.set(id, deadline);
        let response: Response | undefined;
        try {
            if (!await deadline.run(enabled())) return { ok: false, code: 'forbidden' };
            if (!await deadline.run(ext.permissions.contains(STRAVA_PERMISSION))) return { ok: false, code: 'strava-permission-required' };
            await deadline.run(restore());
            if (deadline.signal?.aborted) return { ok: false };
            const refused = refusal();
            if (refused) return refused;
            // The browser attaches the user's own Strava cookies. No code here
            // sees them, and no response header leaves this function.
            response = await deadline.run(fetchImpl(stravaTileUrl(coordinates, sport),
                { signal: deadline.signal, credentials: 'include', referrerPolicy: 'no-referrer', redirect: 'error' }));
            if (response.status === 429) {
                retryAt = Math.max(retryAt, pauseUntil(response));
                const until = retryAt;
                await ext.storage.session.set({ [STRAVA_COOLDOWN_KEY]: until }).catch(() => {});
                return { ok: false, code: 'rate-limit', retryAt: until };
            }
            if (response.status === 401 || response.status === 403) {
                signedOutUntil = Date.now() + SIGN_IN_PAUSE_MS;
                return { ok: false, code: 'strava-sign-in-required' };
            }
            if (temporaryHttpStatus(response.status)) return { ok: false, code: 'temporary' };
            if (response.status === 204) return { ok: true, image: '' };
            const type = response.headers.get('content-type');
            // `missing=empty` asks for an empty answer where nothing is recorded.
            // A 404 is not one: a retired address must not look like quiet terrain.
            if (!response.ok || type && !type.startsWith('image/png')) return { ok: false };
            const image = await readTilePng(response, deadline, (width, height) => width === height && width > 0 && width <= 512);
            return image === null ? { ok: false } : { ok: true, image };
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
            STRAVA_TILE_GET: get,
            STRAVA_TILE_CANCEL: broker.cancel,
            STRAVA_PERMISSION_REQUEST: access.request,
        },
        cancelTab(tabId: number): void { broker.cancelTab(tabId); access.forgetTab(tabId); },
        /** The switch may have been turned off, or access granted after that. Stop
         *  at once and give the Strava permission back. Settings that cannot be
         *  read change nothing. */
        async settingsChanged(): Promise<void> {
            if (await enabled()) return;
            broker.cancelAll();
            if (await ext.permissions.contains(STRAVA_PERMISSION)) await ext.permissions.remove(STRAVA_PERMISSION);
        },
        /** Site access changed. Stop work the user no longer allows. */
        async accessChanged(): Promise<void> {
            if (jobs.size && !await ext.permissions.contains(STRAVA_PERMISSION).catch(() => false)) broker.cancelAll();
        },
    };
}
