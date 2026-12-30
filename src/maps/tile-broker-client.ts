// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// The page half of the worker's permissioned tile brokers (BC parcels, Strava).
// A map sends coordinates, never a provider URL, and gets image bytes back.

export interface BrokerCoordinates {
    z: number;
    x: number;
    y: number;
}

export interface BrokerTileReply {
    ok?: boolean;
    code?: string;
    retryAt?: number;
    image?: string;
}

export type BrokerFetchOptions<Extra> = { signal: AbortSignal } & Extra;
export type BrokerTileFetch<Extra> = (coordinates: unknown, options: BrokerFetchOptions<Extra>) => Promise<Response>;

export function readBrokerCoordinates(value: unknown, minZoom: number, maxZoom: number): BrokerCoordinates | null {
    if (!value || typeof value !== 'object') return null;
    const { z, x, y } = value as { z?: unknown; x?: unknown; y?: unknown };
    if (![z, x, y].every(Number.isSafeInteger)
        || (z as number) < minZoom || (z as number) > maxZoom
        || (y as number) < 0 || (y as number) >= 2 ** (z as number)
        || Math.abs(x as number) > 8 * 2 ** (z as number)) return null;
    const zoom = z as number, n = 2 ** zoom;
    return { z: zoom, x: ((x as number) % n + n) % n, y: y as number };
}

const cancelled = () => new DOMException('Cancelled.', 'AbortError');

export function createBrokerTileFetch<Message, Extra>({ send, request, cancel, accept }: {
    send: (message: Message) => Promise<unknown>;
    request: (requestId: string, coordinates: unknown, options: BrokerFetchOptions<Extra>) => Message;
    cancel: (requestId: string) => Message;
    /** Turns a reply into the tile, or throws the provider's own failure. */
    accept: (reply: BrokerTileReply | null | undefined) => Response;
}): BrokerTileFetch<Extra> {
    return async (coordinates, options) => {
        const { signal } = options, requestId = crypto.randomUUID();
        let rejectAbort!: (reason?: unknown) => void;
        const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
        const abort = (): void => {
            void Promise.resolve(send(cancel(requestId))).catch(() => {});
            rejectAbort(cancelled());
        };
        if (signal.aborted) throw cancelled();
        signal.addEventListener('abort', abort, { once: true });
        try {
            const reply = await Promise.race([send(request(requestId, coordinates, options)), aborted]) as BrokerTileReply | null | undefined;
            if (signal.aborted) throw cancelled();
            return accept(reply);
        } finally {
            signal.removeEventListener('abort', abort);
        }
    };
}

export const brokerRetryAt = (value: unknown): number => typeof value === 'number' && Number.isFinite(value)
    && value > Date.now() && value < Date.now() + 86400000 ? value : Date.now() + 300000;

export function readBrokerImage(image: unknown, failure: string): Response {
    if (typeof image !== 'string' || image.length > 1400000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(image)) throw new Error(failure);
    return new Response(Uint8Array.from(atob(image), character => character.charCodeAt(0)), { headers: { 'content-type': 'image/png' } });
}

// MAIN-world maps cannot reach the worker. They relay through the isolated
// bridge, which re-reads every field before forwarding it.
export function createPageBrokerSend<Message extends { type: string; requestId: string }>(win: Window,
    { tile, reply, cancelType }: { tile: string; reply: string; cancelType: Message['type'] }) {
    const pending = new Map<string, (reply: BrokerTileReply) => void>();
    const send = (message: Message): Promise<BrokerTileReply> => {
        win.postMessage({ __bpbMapLayers: true, dir: 'toCS', type: tile, message }, win.location.origin);
        if (message.type === cancelType) {
            pending.delete(message.requestId);
            return Promise.resolve({ ok: true });
        }
        return new Promise<BrokerTileReply>(resolve => pending.set(message.requestId, resolve));
    };
    const receive = (event: MessageEvent): void => {
        const data = event.data as { __bpbMapLayers?: unknown; dir?: unknown; type?: unknown; requestId?: unknown; reply?: BrokerTileReply } | null | undefined;
        if (event.source !== win || event.origin !== win.location.origin
            || data?.__bpbMapLayers !== true || data.dir !== 'toPage' || data.type !== reply
            || typeof data.requestId !== 'string') return;
        const resolve = pending.get(data.requestId);
        if (!resolve) return;
        pending.delete(data.requestId);
        resolve(data.reply || { ok: false });
    };
    win.addEventListener('message', receive);
    return { send, dispose(cancel: (requestId: string) => Message) {
        for (const [requestId, resolve] of pending) {
            void send(cancel(requestId));
            resolve({ ok: false });
        }
        pending.clear();
        win.removeEventListener('message', receive);
    } };
}
