// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { singleTileSlope, terrainTileUrl } from './slope-grid.ts';
import { validateSlopeImage } from './slope-image.ts';
import { sentinelTileUrl } from './sentinel-core.ts';
import { SLOPE_MIN_ZOOM, overlayTileUrl, tileBounds, publicLandTileSources, mapOverlayCoverage, type OverlayTile } from './map-overlay-providers.ts';
import { drawAlbertaLand } from './canadian-land.ts';
import { CELL_CARRIERS, cellReported, cellSourceTile, createCellMasks, fetchCellMask, paintCellTile, type CellFailures } from './cell-coverage.ts';
import { readStravaSports, stravaDrawOrder } from './strava-sports.ts';
import { colorStravaTile, isStravaReason, type StravaReason } from './strava-heatmap.ts';
import { requestDeadline } from '../net/request-deadline.ts';
import { rateLimitError, cancelResponseBody } from '../net/rate-limit.ts';
import { retryTransient, temporaryHttpStatus } from '../net/retry-transient.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';

export interface OverlayScene {
    id: string;
    bounds: number[];
}

export interface OverlayTileError extends Error {
    code?: string;
    status?: number;
    transient?: boolean;
    retryAt?: number;
    tileFailures?: OverlayTileError[];
    // Which slope provider set a deadline. It can arrive after a source change.
    slopeSource?: SlopeProvider;
}

export interface OverlayActivityState {
    pending: boolean;
    error: boolean;
    partial?: boolean;
    complete: boolean;
    permission?: boolean;
    // Strava only: what the user has to do before tiles can load.
    reason?: StravaReason;
    // Strava only: the picked tile sets that are missing somewhere in view.
    failedSports?: string[];
    retryAt?: number;
    providerCooldowns?: Record<string, number>;
    carriers?: CellFailures;
}

export type OverlayBCTileFetch = (
    coordinates: OverlayTile,
    options: { signal: AbortSignal; landTypes: string[] },
) => Promise<Response>;
export type OverlayStravaTileFetch = (coordinates: OverlayTile, options: { signal: AbortSignal; sport: string }) => Promise<Response>;

export interface OverlayTilesOptions {
    document: Document;
    fetchImpl?: typeof fetch;
    // Who shades slope tiles. Null draws nothing until the owner confirms one.
    slopeSource?: SlopeProvider | null;
    fetchBCTile?: OverlayBCTileFetch;
    // The only way to Strava: its tiles never use this page's own fetch.
    fetchStravaTile?: OverlayStravaTileFetch;
    includeBC?: boolean;
    onError?: (id: string, error: OverlayTileError) => void;
    onActivity?: (id: string, state: OverlayActivityState) => void;
    retryDelayMs?: number;
    acquire?: ReturnType<typeof createOverlayQueue>;
}

export interface OverlayTiles {
    setScenes(next: readonly OverlayScene[]): void;
    setLandTypes(value: unknown): boolean;
    setCarriers(value: unknown): boolean;
    // Replaces the picked sports. Tiles already on screen can be drawn again.
    setStravaSports(value: unknown): boolean;
    cancel(id?: string): void;
    // Replaces the slope provider, cancelling its predecessor's work.
    setSlopeSource(source: SlopeProvider | null): boolean;
    cooldown(id: string, retryAt: number | undefined, slope?: SlopeProvider | null): void;
    retry(id: string): boolean;
    failed(id: string, coordinates: OverlayTile): boolean;
    landCooldowns(value: Record<string, number> | null | undefined): void;
    forget(id: string, coordinates: OverlayTile): void;
    retain(id: string, coordinates: readonly OverlayTile[]): void;
    draw(id: string, coordinates: OverlayTile, canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<HTMLCanvasElement>;
    canvas(): HTMLCanvasElement;
    dispose(): void;
}

interface TileOutcome {
    state: 'pending' | 'loaded' | 'failed';
    partial?: boolean;
    failures?: OverlayTileError[];
    carriers?: { loaded: string[]; failed: string[] };
    failedSports?: string[];
}

interface ActivityBatch {
    outcomes: Map<string, TileOutcome>;
    /** Incomplete tiles that left the view. MapLibre may show one again from its
     *  own cache without another draw, so what it lacks has to come back too. */
    parked?: Map<string, TileOutcome>;
    signature?: string;
}

interface ActiveFlight {
    id: string;
    controller: AbortController;
}

interface QueueEntry {
    start(): void;
}

interface TileSource {
    url: string;
    provider?: string;
    kind?: string;
    bbox?: number[];
    sport?: string;
}

// Every Strava tile costs the user's own account a request, so ticking one more
// sport must not ask again for the ones on screen. Six sports over a 4K window
// and the tiles kept around it are about 1,400, mostly small PNGs. The least
// recently drawn go first, so a view that does not fit would reuse nothing.
const STRAVA_KEPT_TILES = 1600;
const abortError = () => new DOMException('Cancelled.', 'AbortError');
const tileKey = ({ z, x, y }: OverlayTile) => `${z}/${(x % 2 ** z + 2 ** z) % 2 ** z}/${y}`;
// Admission is per network input. A derived output waiting on neighbors
// must never hold a permit while asking for additional permits.
export function createOverlayQueue() {
    const queue: QueueEntry[] = []; let running = 0;
    // Only the four derived-input dispatchers may wait for admission.
    const pending = new Set<QueueEntry>();
    const admit = () => {
        const next = pending.values().next().value;
        if (next) { pending.delete(next); queue.push(next); }
    };
    const acquire = (signal: AbortSignal, waitForSpace = false) => new Promise<() => void>((resolve, reject) => {
        const entry: QueueEntry = { start: () => { signal.removeEventListener('abort', abort); running++; resolve(() => { running--; queue.shift()?.start(); admit(); }); } };
        const abort = () => { const index = queue.indexOf(entry); if (index >= 0) { queue.splice(index, 1); admit(); } else pending.delete(entry); reject(abortError()); };
        if (signal.aborted) { reject(abortError()); return; }
        if (running < 4) entry.start();
        else if (queue.length < 128) { queue.push(entry); signal.addEventListener('abort', abort, { once: true }); }
        else if (waitForSpace && pending.size < 4) { pending.add(entry); signal.addEventListener('abort', abort, {once: true}); }
        else reject(new Error('Too many overlay tiles. Zoom in.'));
    });
    return acquire;
}

// A renderer lifetime owns bounded tile work. The browser cache may reuse public
// tiles; decoded images and scene mosaics never survive this owner.
export function createOverlayTiles({ document: doc, slopeSource: initialSlopeSource = 'aws', fetchImpl = globalThis.fetch, fetchBCTile, fetchStravaTile, includeBC = true,
    onError = () => {}, onActivity = () => {}, retryDelayMs = 350, acquire = createOverlayQueue() }: OverlayTilesOptions): OverlayTiles {
    let scenes: OverlayScene[] = [], generation = 0, disposed = false;
    let landTypes = Schema.mapLandTypes(), carriers = Schema.mapCarriers(), stravaSports = readStravaSports(), slopeSource = initialSlopeSource;
    // Null records that Strava has nothing there.
    const stravaKept = new Map<string, Blob | null>(), stravaShown = new WeakMap<HTMLCanvasElement, readonly string[]>();
    const keepStrava = (key: string, blob: Blob | null) => {
        stravaKept.delete(key); stravaKept.set(key, blob);
        if (stravaKept.size > STRAVA_KEPT_TILES) stravaKept.delete(stravaKept.keys().next().value!);
    };
    // Each displayed tile holds one permit for all its carriers. Masks never
    // wait for a permit themselves, so tiles sharing one cannot deadlock.
    const masks = createCellMasks((carrier, tile, signal) => fetchCellMask(carrier, tile, { fetchImpl, signal, retryDelayMs }));
    const flights = new Set<ActiveFlight>(), blocked = new Map<string, OverlayTileError>();
    const retainLimit = (key: string, error: OverlayTileError): OverlayTileError => {
        // Reuse the recorded error so earlier tile outcomes see an extended
        // deadline too. Land providers remain independent within a mixed tile.
        const limit = blocked.get(key) || error;
        limit.retryAt = Math.max(limit.retryAt || 0, error.retryAt || Date.now() + 300000);
        blocked.set(key, limit); return limit;
    };
    // Each slope provider keeps its own deadline across source changes.
    const limitKey = (id: string, slope: SlopeProvider | null = slopeSource) => id === 'slope' ? `slope:${slope}` : id;
    const activity = new Map<string, ActivityBatch>();
    const landCooldowns = () => Object.fromEntries(
        [...blocked]
            .filter(([key, error]) => key.startsWith('land:') && (error.retryAt ?? 0) > Date.now())
            .map(([key, error]) => [key.slice(5), error.retryAt!]),
    );
    const publish = (id: string, batch: ActivityBatch) => {
        if (disposed || activity.get(id) !== batch) return;
        const outcomes = [...batch.outcomes.values()];
        const missing = outcomes.some(item => item.state === 'failed'), loaded = outcomes.some(item => item.state === 'loaded' || item.partial);
        const pending = outcomes.some(item => item.state === 'pending');
        const failures = outcomes.flatMap(item => item.failures || []);
        const deadlines = failures.filter(error => (error.retryAt ?? 0) > Date.now()).map(error => error.retryAt!);
        // A limited tile that scrolled away leaves no outcome behind.
        const stravaLimit = id === 'strava' ? blocked.get(id)?.retryAt ?? 0 : 0, limited = stravaLimit > Date.now();
        const reason = id === 'strava' ? failures.map(error => error.code).find(isStravaReason) : undefined;
        const reported = new Set(outcomes.flatMap(item => item.carriers?.loaded || []));
        const failed = [...new Set(outcomes.flatMap(item => item.carriers?.failed || []))];
        // Tiles beyond a carrier's data load empty. They say nothing about
        // whether any carrier's coverage arrived.
        const state: OverlayActivityState = { pending, error: missing || limited, partial: missing && (id === 'cell' ? reported.size > 0 : loaded), complete: !pending && !missing,
            ...(id === 'strava' ? { permission: reason === 'strava-permission-required', reason, retryAt: limited ? stravaLimit : 0,
                failedSports: stravaSports.filter(sport => outcomes.some(item => item.failedSports?.includes(sport))) } : {}),
            ...(id === 'land' ? { permission: failures.some(error => error.code === 'bc-permission-required'),
                retryAt: !loaded && failures.length > 0 && deadlines.length === failures.length ? Math.min(...deadlines) : 0,
                providerCooldowns: landCooldowns() } : {}),
            ...(id === 'cell' ? { carriers: Object.fromEntries(failed.map(carrier => [carrier, reported.has(carrier) ? 'partial' : 'failed'])) } : {}) };
        const signature = JSON.stringify(state); if (signature === batch.signature) return;
        batch.signature = signature; onActivity(id, state);
    };
    const abortFlights = (id?: string, except?: AbortSignal, reason?: OverlayTileError) => {
        for (const flight of flights) if ((!id || flight.id === id) && flight.controller.signal !== except) flight.controller.abort(reason);
    };
    // The carriers share one host, so one limit stops the layer as soon as it
    // is known, not when that tile's slowest carrier answers.
    const limitCell = (error: OverlayTileError, except?: AbortSignal): OverlayTileError => {
        const previous = blocked.get('cell')?.retryAt || 0, limit = retainLimit('cell', error);
        if (limit.retryAt! > previous) { abortFlights('cell', except, limit); onError('cell', limit); }
        return limit;
    };
    // A tile the limit kept from drawing is a hole, not an area without
    // coverage. It stays reported after the deadline until something draws it.
    const refuseCell = (key: string, limit: OverlayTileError) => {
        const batch = activity.get('cell') || { outcomes: new Map<string, TileOutcome>() };
        batch.outcomes.set(key, { state: 'failed', failures: [limit], carriers: { loaded: [], failed: carriers } });
        activity.set('cell', batch); publish('cell', batch);
    };
    const cancel = (id?: string) => {
        for (const key of [...activity.keys()]) if (!id || key === id) {
            activity.delete(key); if (!disposed) onActivity(key, { pending: false, error: false, complete: false });
        }
        abortFlights(id);
    };
    const bitmap = async (url: string, signal: AbortSignal, broker: ((signal: AbortSignal) => Promise<Response>) | undefined, id: string, slope: SlopeProvider | null, keep?: (blob: Blob | null) => void): Promise<ImageBitmap | null> => {
        const deadline = requestDeadline.createRequestDeadline();
        const abort = () => deadline.abort(); signal.addEventListener('abort', abort, { once: true });
        let response: Response | undefined;
        try {
            if (signal.aborted) throw abortError();
            response = await deadline.run(broker
                ? broker(deadline.signal ?? signal)
                : fetchImpl(url, { signal: deadline.signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', ...(id === 'snow' ? { cache: 'no-cache' } : {}) }));
            if (response.status === 429) {
                const error = rateLimitError('Map service', response);
                // Block at header receipt. A sibling may release a permit
                // before retryTransient propagates this error to draw().
                // Even a pruned tile can extend the provider's deadline.
                if (id === 'slope' && !disposed) {
                    const key = limitKey(id, slope), previous = blocked.get(key)?.retryAt || 0;
                    const limit = retainLimit(key, Object.assign(error, { slopeSource: slope! }));
                    if (slope === slopeSource) abortFlights(id, signal);
                    if (limit.retryAt! > previous) onError(id, limit);
                    throw limit;
                }
                throw error;
            }
            if (id === 'strava' && response.status === 204) { keep?.(null); return null; } // Nothing recorded here.
            if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw Object.assign(new Error('Map tiles unavailable.'),
                { status: response.status, transient: temporaryHttpStatus(response.status) });
            const terrain = id === 'slope' && slope === 'aws';
            if (terrain && response.headers.get('content-type')?.split(';')[0] !== 'image/png') throw new Error('Expected terrain PNG.');
            const limit = (terrain ? 1 : 4) * 1024 * 1024;
            if (Number(response.headers.get('content-length')) > limit) throw new Error('Map tile too large.');
            const reader = response.body!.getReader(), chunks: BlobPart[] = []; let bytes = 0;
            try {
                while (true) {
                    const part = await deadline.run(reader.read());
                    if (part.done) break;
                    bytes += part.value.byteLength;
                    if (bytes > limit) throw new Error('Map tile too large.');
                    chunks.push(part.value);
                }
            } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
            if (signal.aborted) throw abortError();
            const blob = new Blob(chunks, {type: terrain ? 'image/png' : ''});
            if (terrain) {
                validateSlopeImage(new Uint8Array(await deadline.run(blob.arrayBuffer())), 256);
                signal.throwIfAborted();
            }
            const image = await deadline.run(createImageBitmap(blob, terrain || id === 'strava' ? { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } : {}).then(decoded => {
                if (deadline.expired || signal.aborted) { decoded.close(); throw abortError(); }
                return decoded;
            }));
            if (signal.aborted) { image.close(); throw abortError(); }
            if (terrain && (image.width !== 256 || image.height !== 256)) { image.close(); throw new Error('Invalid terrain dimensions.'); }
            if (image.width > 1024 || image.height > 1024) { image.close(); throw new Error('Map tile too large.'); }
            keep?.(blob);
            return image;
        } finally { cancelResponseBody(response); signal.removeEventListener('abort', abort); deadline.clear(); }
    };
    return {
        setScenes(next) { generation++; scenes = next.slice(0, 8); cancel('sentinel'); },
        setLandTypes(value) {
            const next = Schema.mapLandTypes(value);
            if (JSON.stringify(next) === JSON.stringify(landTypes)) return false;
            landTypes = next; cancel('land'); return true;
        },
        setCarriers(value) {
            const next = Schema.mapCarriers(value);
            if (JSON.stringify(next) === JSON.stringify(carriers)) return false;
            carriers = next; cancel('cell'); return true;
        },
        setStravaSports(value) {
            const next = readStravaSports(value);
            if (JSON.stringify(next) === JSON.stringify(stravaSports)) return false;
            stravaSports = next; cancel('strava'); return true;
        },
        cancel,
        setSlopeSource(source) {
            if (source === slopeSource) return false;
            // Cancel first: this drops the old source's outcomes, so nothing it
            // still delivers can report under the new name.
            cancel('slope'); slopeSource = source; return true;
        },
        cooldown(id, retryAt, slope = slopeSource) {
            if (typeof retryAt === 'number' && Number.isFinite(retryAt) && retryAt > Date.now()) {
                if (id === 'slope' && !slope) return;
                const known = blocked.get(limitKey(id, slope))?.retryAt || 0;
                const limit = retainLimit(limitKey(id, slope), Object.assign(new Error('Map service is busy.'), { code: 'rate-limit', retryAt, ...(id === 'slope' ? { slopeSource: slope! } : {}) }));
                if (id === 'cell') { if (limit.retryAt! > known) abortFlights(id, undefined, limit); }
                // Strava's work checks the limit before each request, and still has
                // kept sports to draw.
                else if (id !== 'strava' && (id !== 'slope' || slope === slopeSource)) abortFlights(id);
            }
        },
        retry(id) {
            if ((blocked.get(limitKey(id))?.retryAt ?? 0) > Date.now()) return false;
            const previous = [...(activity.get(id)?.outcomes.values() || [])];
            if (id === 'land' && previous.length && previous.every(item => item.state === 'failed' && !item.partial
                && item.failures?.length && item.failures.every(error => (error.retryAt ?? 0) > Date.now()))) return false;
            blocked.delete(limitKey(id));
            const outcomes = new Map([...(activity.get(id)?.outcomes || [])].filter(([, item]) => item.state === 'loaded'));
            activity.set(id, { outcomes }); abortFlights(id);
            return true;
        },
        failed(id, coordinates) { return activity.get(id)?.outcomes.get(tileKey(coordinates))?.state === 'failed'; },
        landCooldowns(value) {
            if (!value) return;
            for (const provider of ['us', 'bc', 'ab']) {
                const until = value[provider];
                if (typeof until === 'number' && until > Date.now() && until <= Date.now() + 86400000) {
                    retainLimit(`land:${provider}`, Object.assign(new Error('Land service is busy.'), { code: 'rate-limit', retryAt: until }));
                }
            }
        },
        forget(id, coordinates) { const batch = activity.get(id); if (batch?.outcomes?.delete(tileKey(coordinates))) publish(id, batch); },
        retain(id, coordinates) {
            const batch = activity.get(id); if (!batch?.outcomes) return;
            const keep = new Set(coordinates.map(tileKey));
            const parked = batch.parked ??= new Map();
            for (const [key, item] of batch.outcomes) if (!keep.has(key)) { batch.outcomes.delete(key); if (item.partial) parked.set(key, item); }
            for (const key of keep) { const item = parked.get(key); if (item) { parked.delete(key); batch.outcomes.set(key, item); } }
            publish(id, batch);
        },
        async draw(id, coordinates, canvas, signal) {
            if (disposed || signal?.aborted) throw abortError();
            const slope = slopeSource, local = id === 'slope' && slope === 'aws';
            if (id === 'slope' && !slope) throw abortError();
            const limit = blocked.get(limitKey(id, slope));
            // Sports already loaded can still be shown during a limit.
            if (id !== 'strava' && limit && (limit.retryAt ?? 0) > Date.now()) { if (id === 'cell') refuseCell(tileKey(coordinates), limit); throw limit; }
            const controller = new AbortController(), flight: ActiveFlight = { id, controller }, revision = generation, selected = landTypes, chosen = carriers, sports = stravaSports;
            const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true }); flights.add(flight);
            const batch = activity.get(id) || { outcomes: new Map<string, TileOutcome>() };
            const key = tileKey(coordinates), outcome: TileOutcome = { state: 'pending' };
            batch.outcomes.set(key, outcome); batch.parked?.delete(key);
            activity.set(id, batch); publish(id, batch);
            const working = doc.createElement('canvas'); working.width = working.height = 256;
            const context = working.getContext('2d')!;
            let release: (() => void) | undefined;
            try {
                release = await acquire(controller.signal);
                const [left, bottom, right, top] = tileBounds(coordinates);
                const west = left / 20037508.342789244 * 180, east = right / 20037508.342789244 * 180;
                const latitude = (value: number) => Math.atan(Math.sinh(value / 6378137)) * 180 / Math.PI;
                const south = latitude(bottom), north = latitude(top);
                const intersecting = scenes.filter(scene => {
                    const [w, s, e, n] = scene.bounds, shift = Math.round(((west + east) - (w + e)) / 720) * 360;
                    return n >= south && s <= north && e + shift >= west && w + shift <= east;
                });
                // Scenes are opaque source images with transparent no-data. Draw
                // all of them at full alpha, then let the engine fade this ONE
                // mosaic. Two overlapping scenes at 50% still mean 50%.
                const coverage = mapOverlayCoverage([west, south, east, north]) as Record<string, boolean> | null;
                const supported = coverage?.[id] !== false && (!local || coordinates.z >= SLOPE_MIN_ZOOM);
                if (id === 'strava' && !fetchStravaTile) throw new Error('Strava tiles need the extension worker.');
                const sources: TileSource[] = !supported || id === 'cell' ? [] : id === 'strava' ? stravaDrawOrder(sports).map(sport => ({ url: '', provider: 'strava', sport })) : id === 'land' ? publicLandTileSources(coordinates, selected).filter(source => includeBC || source.provider !== 'bc')
                    : (id === 'sentinel' ? intersecting.map(scene => sentinelTileUrl(scene.id)
                        .replace('{z}', String(coordinates.z)).replace('{x}', String(coordinates.x)).replace('{y}', String(coordinates.y)))
                        : [local ? terrainTileUrl(coordinates) : overlayTileUrl(id, coordinates)])
                        .map(url => ({ url }));
                const failures: OverlayTileError[] = []; let completed = 0;
                // What stopped one sport stops the rest: a limit, or access the user has to give.
                let refused: OverlayTileError | null = null;
                const checkLimit = () => { const held = blocked.get(id); if (held && (held.retryAt ?? 0) > Date.now()) throw held; };
                if (id === 'cell' && supported) {
                    const wanted = CELL_CARRIERS.filter(carrier => chosen.includes(carrier.id) && cellReported(carrier, coordinates));
                    const results = await Promise.allSettled(wanted.map(carrier => masks.read(carrier, cellSourceTile(coordinates), controller.signal)
                        .catch((error: OverlayTileError) => { throw error?.code === 'rate-limit' && !disposed ? limitCell(error, controller.signal) : error; })));
                    if (disposed || controller.signal.aborted) throw abortError();
                    const ready = results.flatMap((result, i) => result.status === 'fulfilled' ? [{ carrier: wanted[i], mask: result.value }] : []);
                    outcome.carriers = { loaded: ready.map(item => item.carrier.id), failed: wanted.filter((_, i) => results[i].status === 'rejected').map(carrier => carrier.id) };
                    completed = ready.length;
                    failures.push(...results.flatMap(result => result.status === 'rejected' ? [result.reason as OverlayTileError] : []));
                    const pixels = context.createImageData(256, 256);
                    paintCellTile(coordinates, ready, pixels.data); context.putImageData(pixels, 0, 0);
                }
                for (const source of sources) {
                    const keptKey = source.sport ? `${source.sport}/${key}` : '', kept = stravaKept.get(keptKey);
                    try {
                        if (source.sport && kept !== undefined) keepStrava(keptKey, kept);
                        else if (source.sport) {
                            checkLimit();
                            if (refused) throw refused;
                        }
                        const providerLimit = blocked.get(`land:${source.provider}`);
                        if (id === 'land' && providerLimit && (providerLimit.retryAt ?? 0) > Date.now()) throw providerLimit;
                        if (source.kind === 'parcels') {
                            const parcelCanvas = await retryTransient(async () => {
                                const tile = doc.createElement('canvas'); tile.width = tile.height = 256;
                                await drawAlbertaLand({ context: tile.getContext('2d')!, bbox: source.bbox!, fetchImpl, signal: controller.signal, landTypes: selected });
                                return tile;
                            }, { signal: controller.signal, delayMs: retryDelayMs });
                            context.drawImage(parcelCanvas, 0, 0);
                        } else {
                            const broker = source.provider === 'strava' ? (requested: AbortSignal) => fetchStravaTile!(coordinates, { signal: requested, sport: source.sport! })
                                : source.provider === 'bc' && fetchBCTile ? (requested: AbortSignal) => fetchBCTile(coordinates, { signal: requested, landTypes: selected }) : undefined;
                            const image = kept !== undefined ? kept && await createImageBitmap(kept, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
                                : await retryTransient(() => {
                                    if (source.sport) checkLimit(); // Another tile may have met it before the second try.
                                    return bitmap(source.url, controller.signal, broker, id, slope, source.sport ? blob => keepStrava(keptKey, blob) : undefined);
                                },
                                { signal: controller.signal, delayMs: retryDelayMs });
                            if (!image) { completed++; continue; }
                            try {
                                if (disposed || controller.signal.aborted || id === 'sentinel' && revision !== generation) throw abortError();
                                if (id === 'strava') {
                                    // Color before scaling: averaging raw intensity first would thin narrow paths.
                                    const native = doc.createElement('canvas'); native.width = image.width; native.height = image.height;
                                    const ink = native.getContext('2d')!; ink.drawImage(image, 0, 0);
                                    const pixels = ink.getImageData(0, 0, image.width, image.height);
                                    colorStravaTile(pixels.data, source.sport!); ink.putImageData(pixels, 0, 0);
                                    context.drawImage(native, 0, 0, 256, 256);
                                } else context.drawImage(image, 0, 0, 256, 256);
                                if (local) {
                                    const pixels = context.getImageData(0, 0, 256, 256);
                                    const field = singleTileSlope(coordinates, pixels.data);
                                    pixels.data.set(field.colors);
                                    context.putImageData(pixels, 0, 0);
                                }
                            } finally { image.close(); }
                        }
                        completed++;
                    } catch (sourceError) {
                        const err = sourceError as OverlayTileError;
                        if (!['land', 'strava'].includes(id) || controller.signal.aborted || err?.name === 'AbortError') throw sourceError;
                        if (id === 'strava') {
                            // Missing access is no sport's own failure.
                            if (!isStravaReason(err?.code)) (outcome.failedSports ??= []).push(source.sport!);
                            if (err?.code === 'rate-limit' && blocked.get(id) !== err) {
                                const known = blocked.get(id)?.retryAt ?? 0, held = retainLimit(id, err);
                                // Other tiles keep going: each one stops at the limit by itself, and
                                // has to draw its kept sports or clear one that was turned off.
                                failures.push(held);
                                if (held.retryAt! > known) onError(id, held);
                            } else failures.push(err);
                            if (isStravaReason(err?.code)) refused = err;
                        } else failures.push(err?.code === 'rate-limit' ? retainLimit(`land:${source.provider}`, err) : err);
                    }
                }
                if (controller.signal.aborted) throw abortError();
                if (failures.length && !completed) throw Object.assign(failures[0], { tileFailures: failures });
                const output = canvas.getContext('2d')!; output.clearRect(0, 0, 256, 256); output.drawImage(working, 0, 0);
                if (id === 'strava') stravaShown.set(canvas, sports);
                outcome.state = failures.length ? 'failed' : 'loaded'; outcome.partial = failures.length > 0; outcome.failures = failures;
                // Cell failures reach the menu as an activity, limits already have.
                if (failures.length && id !== 'cell' && (id !== 'strava' || failures[0].code !== 'rate-limit')) onError(id, failures[0]);
                return canvas;
            } catch (error) {
                let err = error as OverlayTileError;
                // Nothing could replace these pixels, but a sport the user turned
                // off must not stay on the map.
                if (!controller.signal.aborted && stravaShown.get(canvas)?.some(sport => !sports.includes(sport))) {
                    canvas.getContext('2d')!.clearRect(0, 0, 256, 256); stravaShown.delete(canvas);
                }
                const stopped = controller.signal.reason as OverlayTileError | undefined;
                if (id === 'cell' && stopped?.code === 'rate-limit' && activity.get(id)?.outcomes.get(key) === outcome) { refuseCell(key, stopped); throw stopped; }
                if (!controller.signal.aborted && err?.name !== 'AbortError' && batch.outcomes.get(key) === outcome) {
                    outcome.state = 'failed';
                    outcome.failures = err?.tileFailures || [err];
                    if (!['slope', 'cell', 'strava'].includes(id) || err?.code !== 'rate-limit') {
                        if (id !== 'land' && err?.code === 'rate-limit') { err = retainLimit(id, err); abortFlights(id); }
                        onError(id, err);
                    }
                }
                throw err;
            } finally {
                if (outcome.state === 'pending' && batch.outcomes.get(key) === outcome) batch.outcomes.delete(key);
                release?.(); flights.delete(flight); signal?.removeEventListener('abort', abort); publish(id, batch);
            }
        },
        canvas() { const canvas = doc.createElement('canvas'); canvas.width = canvas.height = 256; return canvas; },
        dispose() { disposed = true; cancel(); scenes = []; blocked.clear(); stravaKept.clear(); masks.clear(); },
    };
}
