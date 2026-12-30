// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// Strava's Global Heatmap: where people recorded public activities in the past
// year, one set of tiles for each sport or group in strava-sports.ts. The worker
// asks with the user's own Strava session, only after the user grants this one
// origin. Nothing here reads or stores a Strava cookie.
import { brokerRetryAt, createBrokerTileFetch, createPageBrokerSend, readBrokerCoordinates, readBrokerImage, type BrokerCoordinates, type BrokerTileFetch } from './tile-broker-client.ts';
import { stravaGroup, type StravaGroup } from './strava-sports.ts';

const STRAVA_TILE_ORIGIN = 'https://content-a.strava.com';
export const STRAVA_PERMISSION: { origins: string[] } = { origins: [`${STRAVA_TILE_ORIGIN}/*`] };
export const STRAVA_HEATMAP_PAGE = 'https://www.strava.com/maps/global-heatmap';
export const STRAVA_MIN_ZOOM = 8;
export const STRAVA_MAX_TILE_ZOOM = 15; // Closer views enlarge these tiles.
export const STRAVA_ATTRIBUTION = `<a href="${STRAVA_HEATMAP_PAGE}">Strava Global Heatmap</a>`;

export const readStravaCoordinates = (value: unknown) => readBrokerCoordinates(value, STRAVA_MIN_ZOOM, STRAVA_MAX_TILE_ZOOM);
/** One of the listed tile sets, or null. Nothing else ever becomes part of a URL. */
export const readStravaSport = (value: unknown): string | null => stravaGroup(value) ? value as string : null;
export const stravaTileUrl = ({ z, x, y }: BrokerCoordinates, sport: string) =>
    `${STRAVA_TILE_ORIGIN}/identified/globalheat/${sport}/grayscale/${z}/${x}/${y}.png?v=20&missing=empty`;

// One lookup per group, built when that group is first drawn.
const LOOKUPS = new Map<string, Uint8ClampedArray>();
const lookup = (group: StravaGroup) => {
    let table = LOOKUPS.get(group.id);
    if (!table) {
        table = Uint8ClampedArray.from({ length: 256 * 4 }, (_, i) => {
            const heat = i >> 2, channel = i & 3;
            // No activity is clear. The faintest recorded path stays visible.
            if (channel === 3) return heat ? 90 + 165 * Math.sqrt(heat / 255) : 0;
            const upper = heat >= 128, [low, high] = upper ? [group.ramp[1], group.ramp[2]] : [group.ramp[0], group.ramp[1]];
            return low[channel] + (high[channel] - low[channel]) * (upper ? (heat - 128) / 127 : heat / 128);
        });
        LOOKUPS.set(group.id, table);
    }
    return table;
};
/** The colors a group is drawn in, quiet to busy, for its row in the menu. */
export const stravaSwatch = ({ ramp }: StravaGroup) => `linear-gradient(90deg, ${ramp.map(color => `rgb(${color.join(', ')})`).join(', ')})`;
export const STRAVA_LEGEND = 'Public Strava activities from the past year. A clear area doesn’t mean nobody goes there, and heat doesn’t mean a route is open or safe. '
    + 'Strava can see the areas you view.';
export const STRAVA_SCALE = 'Dark lines are quiet trails, bright ones are busy.';
export const STRAVA_LINKS = [{ label: 'View on Strava', href: STRAVA_HEATMAP_PAGE }];

/** Colors one sport's grayscale intensity in place, at the tile's native resolution. */
export function colorStravaTile(pixels: Uint8ClampedArray, sport: string): void {
    const table = lookup(stravaGroup(sport)!);
    for (let i = 0; i < pixels.length; i += 4) {
        const heat = pixels[i + 3] ? pixels[i] * 4 : 0;
        for (let channel = 0; channel < 4; channel++) pixels[i + channel] = table[heat + channel];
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
    | { type: 'STRAVA_TILE_GET'; coordinates: BrokerCoordinates | null; sport: string | null; requestId: string }
    | { type: 'STRAVA_TILE_CANCEL'; requestId: string };
const cancel = (requestId: string): StravaTileMessage => ({ type: 'STRAVA_TILE_CANCEL', requestId });
type Sport = { sport: string };

/** Resolves to the tile, or an empty 204 where Strava has nothing to draw. */
export function createStravaTileFetch(send: (message: StravaTileMessage) => Promise<unknown>): BrokerTileFetch<Sport> {
    return createBrokerTileFetch<StravaTileMessage, Sport>({ send, cancel,
        request: (requestId, coordinates, { sport }) => ({ type: 'STRAVA_TILE_GET', coordinates: readStravaCoordinates(coordinates), sport: readStravaSport(sport), requestId }),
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

export function createPageStravaTileFetch(win: Window): BrokerTileFetch<Sport> & { dispose(): void } {
    const page = createPageBrokerSend<StravaTileMessage>(win, { tile: 'stravaTile', reply: 'stravaTileReply', cancelType: 'STRAVA_TILE_CANCEL' });
    return Object.assign(createStravaTileFetch(page.send), { dispose: () => page.dispose(cancel) });
}
