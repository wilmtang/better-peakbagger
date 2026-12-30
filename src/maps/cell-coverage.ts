// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { requestDeadline } from '../net/request-deadline.ts';
import { rateLimitError, cancelResponseBody } from '../net/rate-limit.ts';
import { retryTransient, temporaryHttpStatus } from '../net/retry-transient.ts';
import { regionCoverage, US_REGIONS } from './canadian-land.ts';

// Carriers' 2021 FCC filings: modelled outdoor 4G LTE at 5/1 Mbps, published as
// one tile set per carrier by the US Forest Service. Each tile is a single
// color whose alpha is the coverage mask, so the extension draws its own.
export interface CellTile { z: number; x: number; y: number; }
export interface CellCarrier {
    readonly id: string;
    readonly label: string;
    /** What the map and the menu swatch draw. */
    readonly color: readonly number[];
    /** The provider's own fill. Anything else is not a coverage mask. */
    readonly source: readonly number[];
    readonly service: string;
    /** The service's published Web Mercator extent. Every tile that touches it
     *  exists, and every other tile is a 404: nothing was reported there. */
    readonly extent: readonly number[];
}
// Dark, middle and light, so stripes stay apart by lightness as well as hue: at map
// scale the eye loses thin stripes' hue first, and some eyes never had it.
export const CELL_CARRIERS: readonly CellCarrier[] = Object.freeze([
    { id: 'att', label: 'AT&T', color: [0, 30, 170], source: [0, 112, 255], service: 'ATT_Mobility_LTE_Data', extent: [-18523752.3, 2140776.1, -7452851.3, 11335050.1] },
    { id: 'tmo', label: 'T-Mobile', color: [255, 72, 160], source: [255, 0, 197], service: 'TMobile_LTE_Data', extent: [-17784900, 1999638.8, -7189000, 6302799.9] },
    { id: 'vzw', label: 'Verizon', color: [255, 221, 0], source: [255, 0, 0], service: 'Verizon_LTE_Data', extent: [-17836641.8, 2144435.8, -7452840.4, 9780040.2] },
]);
export const CELL_DATE = '4G LTE, 2021';
export const CELL_CAVEAT = 'Carrier estimates for outdoors. Real signal may differ.';
export const CELL_CLEAR = 'Clear areas have no reported LTE.';
export const CELL_NO_CARRIERS = 'Choose a carrier to show coverage.';
export const CELL_OUTSIDE = 'The 2021 data doesn’t cover this area.';
export const CELL_SOURCE = 'https://www.fcc.gov/BroadbandData/MobileMaps/mobile-map';
export const CELL_MASK_ZOOM = 13; // The sharpest data published.
// Closer views enlarge the mask but redraw the stripes, so they stay one size.
export const CELL_MAX_TILE_ZOOM = 18;

const SIZE = 256, WORLD = 20037508.342789244;
// Puerto Rico and the US Virgin Islands. Guam, the Northern Mariana Islands and
// American Samoa are in none of the three services.
const CARIBBEAN = [-68, 17.5, -64.4, 18.7];
export const cellCoverage = (bounds: readonly number[]) => regionCoverage(bounds, US_REGIONS)
    || [-360, 0, 360].some(offset => bounds[0] + offset < CARIBBEAN[2] && bounds[2] + offset > CARIBBEAN[0] && bounds[1] < CARIBBEAN[3] && bounds[3] > CARIBBEAN[1]);

export const cellSummary = (selected: readonly string[]) => {
    const carriers = CELL_CARRIERS.filter(carrier => selected.includes(carrier.id));
    return carriers.length === 1 ? carriers[0].label : carriers.length ? `${carriers.length} carriers` : 'No carriers';
};
/** What went wrong for each carrier that failed: nowhere loaded, or only in places. */
export type CellFailures = Record<string, 'failed' | 'partial'>;
export function cellStatusText({ error, pending, partial, carriers = {} }: { error?: boolean; pending?: boolean; partial?: boolean; carriers?: CellFailures }) {
    if (!error) return pending ? 'Loading coverage…' : '';
    const failed = CELL_CARRIERS.filter(carrier => carriers[carrier.id]);
    if (!partial || !failed.length) return 'Coverage didn’t load.';
    if (failed.length === CELL_CARRIERS.length) return 'Some coverage didn’t load, so it’s missing here.';
    const names = failed.map(carrier => carrier.label).join(' and ');
    return `${failed.some(carrier => carriers[carrier.id] === 'partial') ? 'Some ' : ''}${names} coverage didn’t load.`;
}

/** The published tile behind a displayed one. */
export function cellSourceTile({ z, x, y }: CellTile): CellTile {
    const wrapped = (x % 2 ** z + 2 ** z) % 2 ** z, up = 2 ** Math.max(0, z - CELL_MASK_ZOOM);
    return { z: Math.min(z, CELL_MASK_ZOOM), x: Math.floor(wrapped / up), y: Math.floor(y / up) };
}
export function cellReported({ extent }: CellCarrier, tile: CellTile) {
    const { z, x, y } = cellSourceTile(tile), span = WORLD * 2 / 2 ** z, west = x * span - WORLD, north = WORLD - y * span;
    return west < extent[2] && west + span > extent[0] && north > extent[1] && north - span < extent[3];
}
// The service orders its path zoom/row/column.
export const cellTileUrl = ({ service }: CellCarrier, { z, x, y }: CellTile) =>
    `https://tiles.arcgis.com/tiles/YnOQrIGdN9JGtBh4/arcgis/rest/services/${service}/MapServer/tile/${z}/${y}/${x}`;

/** Coverage alpha for one source tile, or null where nothing is covered. */
export type CellMask = Uint8Array | null;
export function readCellMask(pixels: ArrayLike<number>, { source }: Pick<CellCarrier, 'source'>): CellMask {
    const mask = new Uint8Array(SIZE * SIZE); let covered = false;
    for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
        const alpha = pixels[p + 3]; if (!alpha) continue;
        // A browser that blocks canvas reading returns white or noise. Drawn as
        // coverage, that would promise signal everywhere. Published edges fade
        // toward a lighter hue, so there a channel may rise, but only if it has ink.
        if (alpha > 127 && source.some((value, channel) => {
            const drift = pixels[p + channel] - value;
            return drift < -40 || drift > 40 && (alpha > 250 || !value);
        })) throw new Error('Unexpected coverage tile.');
        mask[i] = alpha; covered = true;
    }
    return covered ? mask : null;
}
const MASK_LIMIT = 1024 * 1024;
interface MaskRequest { fetchImpl: typeof fetch; signal: AbortSignal; retryDelayMs?: number; timeoutMs?: number; }
export async function fetchCellMask(carrier: CellCarrier, tile: CellTile, { fetchImpl, signal, retryDelayMs, timeoutMs }: MaskRequest): Promise<CellMask> {
    return retryTransient(async () => {
        const deadline = requestDeadline.createRequestDeadline(timeoutMs), abort = () => deadline.abort();
        signal.addEventListener('abort', abort, { once: true });
        let response: Response | undefined;
        try {
            signal.throwIfAborted();
            response = await deadline.run(fetchImpl(cellTileUrl(carrier, tile), { signal: deadline.signal, credentials: 'omit', redirect: 'error',
                referrerPolicy: 'no-referrer' }));
            if (response.status === 429) throw rateLimitError('Map service', response);
            if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw Object.assign(new Error('Coverage tile unavailable.'),
                { status: response.status, transient: temporaryHttpStatus(response.status) });
            if (Number(response.headers.get('content-length')) > MASK_LIMIT) throw new Error('Coverage tile too large.');
            const reader = response.body!.getReader(), chunks: BlobPart[] = []; let bytes = 0;
            try {
                for (;;) {
                    const part = await deadline.run(reader.read()); if (part.done) break;
                    bytes += part.value.byteLength; if (bytes > MASK_LIMIT) throw new Error('Coverage tile too large.');
                    chunks.push(part.value);
                }
            } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
            const image = await deadline.run(createImageBitmap(new Blob(chunks)).then(decoded => {
                if (deadline.expired || signal.aborted) { decoded.close(); throw new DOMException('Cancelled.', 'AbortError'); }
                return decoded;
            }));
            try {
                if (image.width !== SIZE || image.height !== SIZE) throw new Error('Unexpected coverage tile.');
                const context = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true })!;
                context.drawImage(image, 0, 0);
                return readCellMask(context.getImageData(0, 0, SIZE, SIZE).data, carrier);
            } finally { image.close(); }
        } finally { cancelResponseBody(response); signal.removeEventListener('abort', abort); deadline.clear(); }
    }, { signal, delayMs: retryDelayMs });
}

/** Shares each mask between the displayed tiles that enlarge it. A request stops
 *  once no tile waits for it, and the newest masks stay for the next redraw. The
 *  limit, 24 MB, holds a 4K view of all three carriers, so Retry repeats nothing. */
export function createCellMasks(load: (carrier: CellCarrier, tile: CellTile, signal: AbortSignal) => Promise<CellMask>, limit = 384) {
    interface Entry { promise: Promise<CellMask>; controller: AbortController; waiting: number; settled: boolean; }
    const entries = new Map<string, Entry>();
    return {
        read(carrier: CellCarrier, tile: CellTile, signal: AbortSignal): Promise<CellMask> {
            if (signal.aborted) return Promise.reject(new DOMException('Cancelled.', 'AbortError'));
            const key = `${carrier.id}/${tile.z}/${tile.x}/${tile.y}`;
            let entry = entries.get(key);
            if (entry) entries.delete(key); // Reinserted below as the newest.
            else {
                const controller = new AbortController(), created: Entry = { controller, waiting: 0, settled: false, promise: load(carrier, tile, controller.signal) };
                created.promise.then(() => {
                    created.settled = true;
                    for (const [old, item] of entries) { if (entries.size <= limit) break; if (item.settled) entries.delete(old); }
                }, () => { if (entries.get(key) === created) entries.delete(key); });
                entry = created;
            }
            entries.set(key, entry);
            const shared = entry; shared.waiting++;
            return new Promise((resolve, reject) => {
                const leave = () => { signal.removeEventListener('abort', abort); shared.waiting--; };
                const abort = () => {
                    leave(); reject(new DOMException('Cancelled.', 'AbortError'));
                    if (!shared.waiting && !shared.settled) { if (entries.get(key) === shared) entries.delete(key); shared.controller.abort(); }
                };
                signal.addEventListener('abort', abort, { once: true });
                shared.promise.then(mask => { if (!signal.aborted) { leave(); resolve(mask); } },
                    (error: unknown) => { if (!signal.aborted) { leave(); reject(error); } });
            });
        },
        clear() { for (const entry of entries.values()) if (!entry.settled) entry.controller.abort(); entries.clear(); },
    };
}

// One displayed tile's share of a mask, smoothed when it is enlarged.
function displayedMask(mask: Uint8Array, { z, x, y }: CellTile): Uint8Array {
    if (z <= CELL_MASK_ZOOM) return mask;
    const scale = 2 ** (z - CELL_MASK_ZOOM), shown = new Uint8Array(SIZE * SIZE);
    const axis = (tile: number) => Array.from({ length: SIZE }, (_, pixel) => {
        const at = (((tile % scale + scale) % scale) * SIZE + pixel + 0.5) / scale - 0.5, low = Math.max(0, Math.floor(at));
        return { low, high: Math.min(SIZE - 1, low + 1), part: Math.max(0, at - low) };
    });
    const across = axis(x);
    axis(y).forEach((row, py) => across.forEach((column, px) => {
        const top = mask[row.low * SIZE + column.low] * (1 - column.part) + mask[row.low * SIZE + column.high] * column.part;
        const bottom = mask[row.high * SIZE + column.low] * (1 - column.part) + mask[row.high * SIZE + column.high] * column.part;
        shown[py * SIZE + px] = top * (1 - row.part) + bottom * row.part;
    }));
    return shown;
}
/** Which of `count` carriers owns this diagonal. Measured across, stripes are 4.2
 *  px wide, or 5.7 from zoom 12: thinner ones blend, wider ones skip small patches. */
export const cellLane = (count: number, diagonal: number, zoom: number) => Math.floor(diagonal / (zoom < 12 ? 6 : 8)) % count;
/** Paints solid color where one carrier reports coverage and one stripe for each
 *  where several do. Stripes touch: a gap would read as missing coverage.
 *  Phase follows the whole map, so stripes meet at tile edges. */
export function paintCellTile(tile: CellTile, layers: readonly { carrier: Pick<CellCarrier, 'color'>; mask: CellMask }[], output: Uint8ClampedArray) {
    const shown = layers.flatMap(({ carrier, mask }) => mask ? [{ color: carrier.color, mask: displayedMask(mask, tile) }] : []);
    const wrapped = (tile.x % 2 ** tile.z + 2 ** tile.z) % 2 ** tile.z;
    const phase = (wrapped + tile.y) * SIZE % 144; // 144 holds whole 12, 16, 18 and 24 px periods.
    const present: (readonly number[])[] = [];
    for (let y = 0, i = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++, i++) {
        present.length = 0;
        for (const layer of shown) if (layer.mask[i] > 127) present.push(layer.color);
        if (!present.length) continue;
        output.set(present[cellLane(present.length, phase + x + y, tile.z)], i * 4); output[i * 4 + 3] = 255;
    }
}

export const cellPointTile = ({ latitude, longitude }: { latitude: number; longitude: number }) => {
    const n = 2 ** CELL_MASK_ZOOM * SIZE, radians = latitude * Math.PI / 180;
    const across = Math.min(n - 1, Math.floor((longitude + 180) / 360 * n)), down = Math.floor((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * n);
    return { tile: { z: CELL_MASK_ZOOM, x: Math.floor(across / SIZE), y: Math.floor(down / SIZE) }, pixel: down % SIZE * SIZE + across % SIZE };
};
