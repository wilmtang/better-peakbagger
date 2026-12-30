// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// Strava's Global Heatmap: where people recorded runs, walks and hikes in the
// past year. The worker asks with the user's own Strava session, only after the
// user grants this one origin. Nothing here reads or stores a Strava cookie.
import { brokerRetryAt, createBrokerTileFetch, createPageBrokerSend, readBrokerCoordinates, readBrokerImage, type BrokerCoordinates, type BrokerTileFetch } from './tile-broker-client.ts';

const STRAVA_TILE_ORIGIN = 'https://content-a.strava.com';
export const STRAVA_PERMISSION: { origins: string[] } = { origins: [`${STRAVA_TILE_ORIGIN}/*`] };
export const STRAVA_HEATMAP_PAGE = 'https://www.strava.com/maps/global-heatmap';
export const STRAVA_MIN_ZOOM = 8;
export const STRAVA_MAX_TILE_ZOOM = 15; // Closer views enlarge these tiles.
export const STRAVA_ATTRIBUTION = `<a href="${STRAVA_HEATMAP_PAGE}">Strava Global Heatmap</a>`;

export const readStravaCoordinates = (value: unknown) => readBrokerCoordinates(value, STRAVA_MIN_ZOOM, STRAVA_MAX_TILE_ZOOM);
// `run` is Strava's name for all foot sports: runs, trail runs, walks and hikes.
export const stravaTileUrl = ({ z, x, y }: BrokerCoordinates) =>
    `${STRAVA_TILE_ORIGIN}/identified/globalheat/run/grayscale/${z}/${x}/${y}.png?v=20&missing=empty`;

// Violet to pink to yellow, clear of the slope bands' reds and topo-map blues.
const RAMP = [[0, 91, 33, 182], [128, 219, 39, 119], [255, 253, 224, 71]];
const LOOKUP = Uint8ClampedArray.from({ length: 256 * 4 }, (_, i) => {
    const heat = i >> 2, channel = i & 3;
    // No activity is clear. The faintest recorded path stays visible.
    if (channel === 3) return heat ? 90 + 165 * Math.sqrt(heat / 255) : 0;
    const from = heat < 128 ? 0 : 1, [start, ...low] = RAMP[from], [end, ...high] = RAMP[from + 1];
    return low[channel] + (high[channel] - low[channel]) * (heat - start) / (end - start);
});
const swatch = (heat: number) => `rgb(${[...LOOKUP.subarray(heat * 4, heat * 4 + 3)].join(',')})`;
export const STRAVA_LEGEND_ENTRIES = [{ label: 'Low', color: swatch(24) }, { label: 'Medium', color: swatch(128) }, { label: 'High', color: swatch(240) }];
export const STRAVA_LEGEND = 'Relative activity from public runs, walks and hikes recorded on Strava in the past year. A clear area doesn’t mean nobody goes there, and heat doesn’t mean a path is open or safe. '
    + 'Uses your Strava sign-in, so Strava can see the areas you view.';
export const STRAVA_LINKS = [{ label: 'View on Strava', href: STRAVA_HEATMAP_PAGE }];

/** Colors grayscale intensity in place, at the tile's native resolution. */
export function colorStravaTile(pixels: Uint8ClampedArray): void {
    for (let i = 0; i < pixels.length; i += 4) {
        const heat = pixels[i + 3] ? pixels[i] * 4 : 0;
        for (let channel = 0; channel < 4; channel++) pixels[i + channel] = LOOKUP[heat + channel];
    }
}

// Why Strava gave no tile, beyond an ordinary failure. Every one needs the user.
export const STRAVA_REASONS = {
    'strava-permission-required': 'Allow access to Strava’s map tiles.',
    // Being signed in to Strava is not enough. Strava lets the tiles through only
    // after its heatmap page has been opened, and that access runs out again.
    'strava-sign-in-required': 'Open Strava’s heatmap page, sign in if asked, then come back here.',
    'strava-private-window': 'Not available in private windows.',
} as const;
export type StravaReason = keyof typeof STRAVA_REASONS;
export const isStravaReason = (code: unknown): code is StravaReason => typeof code === 'string' && Object.hasOwn(STRAVA_REASONS, code);

export const STRAVA_PAGE_ACTION = 'Open Strava’s heatmap page. Opens in a new tab.';
// Longer than the worker's pause after a refusal, so a second quick return asks
// Strava again instead of hearing the first answer.
export const STRAVA_RETURN_GAP_MS = 4000;
/** Opens the page that renews tile access. It learns nothing about this one. */
export const openStravaHeatmap = (win: Window): void => { win.open(STRAVA_HEATMAP_PAGE, '_blank', 'noopener,noreferrer'); };

export type StravaTileMessage =
    | { type: 'STRAVA_TILE_GET'; coordinates: BrokerCoordinates | null; requestId: string }
    | { type: 'STRAVA_TILE_CANCEL'; requestId: string };
const cancel = (requestId: string): StravaTileMessage => ({ type: 'STRAVA_TILE_CANCEL', requestId });
type NoExtra = Record<never, never>;

/** Resolves to the tile, or an empty 204 where Strava has nothing to draw. */
export function createStravaTileFetch(send: (message: StravaTileMessage) => Promise<unknown>): BrokerTileFetch<NoExtra> {
    return createBrokerTileFetch<StravaTileMessage, NoExtra>({ send, cancel,
        request: (requestId, coordinates) => ({ type: 'STRAVA_TILE_GET', coordinates: readStravaCoordinates(coordinates), requestId }),
        accept(reply) {
            if (reply?.ok) return reply.image === '' ? new Response(null, { status: 204 }) : readBrokerImage(reply.image, 'Invalid Strava tile.');
            if (reply?.code === 'rate-limit') throw Object.assign(new Error('Strava is busy. Try again later.'), {
                code: 'rate-limit', retryAt: brokerRetryAt(reply.retryAt) });
            if (reply?.code === 'temporary') throw Object.assign(new Error('Strava is temporarily unavailable.'), { transient: true });
            const code = isStravaReason(reply?.code) ? reply.code : null;
            throw Object.assign(new Error(code ? STRAVA_REASONS[code] : 'Strava’s heatmap couldn’t load. Try again.'), { code: code ?? 'tile-unavailable' });
        },
    });
}

export function createPageStravaTileFetch(win: Window): BrokerTileFetch<NoExtra> & { dispose(): void } {
    const page = createPageBrokerSend<StravaTileMessage>(win, { tile: 'stravaTile', reply: 'stravaTileReply', cancelType: 'STRAVA_TILE_CANCEL' });
    return Object.assign(createStravaTileFetch(page.send), { dispose: () => page.dispose(cancel) });
}
