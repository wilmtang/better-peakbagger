// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — Open-Meteo transport for weather content scripts.
//
// A drop-in `fetch` for the weather clients. Without a saved Open-Meteo key —
// the default — it is exactly `globalThis.fetch` against the free service.
// With one, counted data requests go to the worker, which owns the key and
// fetches the customer host (see `src/background/open-meteo-routes.ts`); this
// side rebuilds an ordinary `Response` so every client keeps its existing
// status, rate-limit, content-type and bounded-read handling unchanged.
//
// This module reads only the non-secret `bpbOpenMeteoKeyed` flag, never the
// key. Unless the keyed request itself failed on the network or timed out, any
// other outcome — no key saved, a declined key, a worker error or no worker —
// repeats the request once on the free service so weather keeps working; the
// worker records declined keys for Settings.

import { openMeteoKey as Key } from './open-meteo-key.ts';

interface StorageChange { newValue?: unknown }
interface TransportExtension {
    runtime?: { id?: string; sendMessage(message: unknown): Promise<unknown> };
    storage?: {
        local?: { get(keys: string): Promise<Record<string, unknown>> };
        onChanged?: { addListener(listener: (changes: Record<string, StorageChange>, area: string) => void): void };
    };
}

export interface OpenMeteoTransportOptions {
    extensionApi?: TransportExtension | null;
    fetchFn?: typeof globalThis.fetch;
}

type KeyedReply = {
    ok?: boolean;
    fallback?: boolean;
    status?: unknown;
    headers?: unknown;
    body?: unknown;
    error?: { code?: unknown };
};

const resolveExtension = (): TransportExtension | null => {
    const scope = globalThis as typeof globalThis & { browser?: TransportExtension; chrome?: TransportExtension };
    const api = scope.browser?.runtime?.id ? scope.browser : scope.chrome?.runtime?.id ? scope.chrome : null;
    return api || null;
};

const abortError = () => new DOMException('Cancelled.', 'AbortError');

const requestUrl = (input: RequestInfo | URL): string =>
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const headersFrom = (value: unknown): Headers => {
    const headers = new Headers();
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [name, header] of Object.entries(value as Record<string, unknown>)) {
            if (typeof header === 'string') headers.set(name, header);
        }
    }
    return headers;
};

export function createOpenMeteoFetch({ extensionApi = resolveExtension(), fetchFn }: OpenMeteoTransportOptions = {}): typeof globalThis.fetch {
    // Resolved at call time so a test or page-lifecycle stub of the global
    // fetch keeps working, exactly as the clients' former default did.
    const direct: typeof globalThis.fetch = (input, init) => (fetchFn ?? globalThis.fetch)(input, init);
    let keyed: Promise<boolean> | null = null;
    const readFlag = (): Promise<boolean> => {
        if (keyed) return keyed;
        const local = extensionApi?.storage?.local;
        keyed = local
            ? Promise.resolve().then(() => local.get(Key.FLAG_KEY)).then(result => result?.[Key.FLAG_KEY] === true, () => false)
            : Promise.resolve(false);
        try {
            extensionApi?.storage?.onChanged?.addListener((changes, area) => {
                if (area === 'local' && Object.hasOwn(changes, Key.FLAG_KEY)) {
                    keyed = Promise.resolve(changes[Key.FLAG_KEY]?.newValue === true);
                }
            });
        } catch { /* A torn-down extension context keeps the last answer. */ }
        return keyed;
    };

    const viaWorker = async (url: string, signal: AbortSignal | null | undefined): Promise<KeyedReply | null> => {
        if (signal?.aborted) throw abortError();
        let onAbort: (() => void) | undefined;
        const aborted = new Promise<never>((_, reject) => {
            onAbort = () => reject(abortError());
            signal?.addEventListener('abort', onAbort, { once: true });
        });
        aborted.catch(() => {});
        try {
            const reply = await Promise.race([
                Promise.resolve().then(() => extensionApi!.runtime!.sendMessage({ type: Key.FETCH_MESSAGE, url })),
                aborted,
            ]);
            return reply && typeof reply === 'object' ? reply as KeyedReply : null;
        } catch (error) {
            if ((error as { name?: unknown })?.name === 'AbortError') throw error;
            return null;
        } finally {
            if (onAbort) signal?.removeEventListener('abort', onAbort);
        }
    };

    return async (input, init) => {
        const url = requestUrl(input);
        if (!extensionApi?.runtime || !Key.isKeyedUrl(url) || !await readFlag()) return direct(input, init);
        const reply = await viaWorker(url, init?.signal);
        if (reply?.ok === true && Number.isInteger(reply.status) && typeof reply.body === 'string') {
            const status = reply.status as number;
            if (status >= 200 && status <= 599) {
                return new Response([101, 103, 204, 205, 304].includes(status) ? null : reply.body,
                    { status, headers: headersFrom(reply.headers) });
            }
        }
        const code = reply?.error?.code;
        if (reply && reply.ok !== true && (code === 'network' || code === 'timeout')) {
            // Open-Meteo itself was unreachable or slow. Report it the way a
            // direct fetch would rather than spend a second request.
            throw new TypeError('Open-Meteo request failed.');
        }
        return direct(input, init);
    };
}

// The weather clients' default transport.
export const openMeteoFetch: typeof globalThis.fetch = createOpenMeteoFetch();
