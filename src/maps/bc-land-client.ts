// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { brokerRetryAt, createBrokerTileFetch, createPageBrokerSend, readBrokerCoordinates, readBrokerImage, type BrokerCoordinates, type BrokerTileFetch } from './tile-broker-client.ts';

export type BCTileMessage =
    | { type: 'BC_LAND_TILE_GET'; coordinates: BrokerCoordinates | null; landTypes: string[]; requestId: string }
    | { type: 'BC_LAND_TILE_CANCEL'; requestId: string };

export type BCTileSend = (message: BCTileMessage) => Promise<unknown>;

export const readBCTileCoordinates = (value: unknown) => readBrokerCoordinates(value, 8, 15);
const cancel = (requestId: string): BCTileMessage => ({ type: 'BC_LAND_TILE_CANCEL', requestId });

export function createBCTileFetch(send: BCTileSend): BrokerTileFetch<{ landTypes?: unknown }> {
    return createBrokerTileFetch<BCTileMessage, { landTypes?: unknown }>({ send, cancel,
        request: (requestId, coordinates, { landTypes }) => ({ type: 'BC_LAND_TILE_GET',
            coordinates: readBCTileCoordinates(coordinates), landTypes: Schema.mapLandTypes(landTypes), requestId }),
        accept(reply) {
            if (reply?.ok) return readBrokerImage(reply.image, 'Invalid BC map tile.');
            if (reply?.code === 'rate-limit') throw Object.assign(new Error('BC map service is busy. Try again later.'), {
                code: 'rate-limit', retryAt: brokerRetryAt(reply.retryAt) });
            if (reply?.code === 'temporary') throw Object.assign(new Error('BC map service is temporarily unavailable.'), { transient: true });
            const permission = reply?.code === 'bc-permission-required';
            throw Object.assign(new Error(permission ? 'Allow BC parcel maps.' : 'BC parcels unavailable. Retry.'),
                { code: permission ? 'bc-permission-required' : 'tile-unavailable' });
        },
    });
}

// MAIN-world maps relay coordinates and allowlisted classes, never provider queries.
export function createPageBCTileFetch(win: Window): BrokerTileFetch<{ landTypes?: unknown }> & { dispose(): void } {
    const page = createPageBrokerSend<BCTileMessage>(win, { tile: 'bcTile', reply: 'bcTileReply', cancelType: 'BC_LAND_TILE_CANCEL' });
    return Object.assign(createBCTileFetch(page.send), { dispose: () => page.dispose(cancel) });
}
