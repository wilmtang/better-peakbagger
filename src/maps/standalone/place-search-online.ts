// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readBoundedResponseText } from '../../net/bounded-text.ts';
import { cancelResponseBody, readRetryAt, retryAfterAt } from '../../net/rate-limit.ts';
import { requestDeadline } from '../../net/request-deadline.ts';
import type { PeakBounds } from './peak-catalog.ts';
import { readPlaceReply, type NameQuery } from './place-search-model.ts';

export type PlaceRequest = NameQuery & { version: 1; bounds?: PeakBounds };
type PlaceReply = { kind: 'ready'; value: NonNullable<ReturnType<typeof readPlaceReply>> }
    | { kind: 'limited'; retryAt: number } | { kind: 'retired' | 'failed' | 'cancelled' };

export async function requestPlaces(endpoint: string, input: PlaceRequest, owner: AbortSignal, fetcher: typeof fetch): Promise<PlaceReply> {
    const deadline = requestDeadline.createRequestDeadline(2000);
    const signal = AbortSignal.any([owner, deadline.signal!]);
    try {
        if (owner.aborted) return { kind: 'cancelled' };
        const response = await deadline.run(fetcher(endpoint, {
            method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'text/plain' },
            mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal,
        }));
        if (response.status === 429) {
            cancelResponseBody(response);
            return { kind: 'limited', retryAt: retryAfterAt(response.headers) ?? Date.now() + 60_000 };
        }
        if (owner.aborted) { cancelResponseBody(response); return { kind: 'cancelled' }; }
        if (response.status === 410) { cancelResponseBody(response); return { kind: 'retired' }; }
        if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
            cancelResponseBody(response);
            return { kind: 'failed' };
        }
        const text = await deadline.run(readBoundedResponseText(response, { maxBytes: 32 * 1024, signal, label: 'Place search' }));
        if (owner.aborted) return { kind: 'cancelled' };
        const value = readPlaceReply(JSON.parse(text));
        return value ? { kind: 'ready', value } : { kind: 'retired' };
    } catch { return { kind: owner.aborted ? 'cancelled' : 'failed' }; }
    finally { deadline.clear(); }
}

const KEY = 'bpbOutdoorPlaceSearchRetryAt';

export function createPlaceSearchQuota(storage?: chrome.storage.SessionStorageArea, locks?: LockManager) {
    let until = 0;
    const listeners = new Set<(retryAt: number) => void>();
    const apply = (value: unknown) => {
        const next = Math.max(readRetryAt(value) ?? 0, readRetryAt(until) ?? 0);
        if (next !== until) {
            until = next;
            for (const listener of listeners) listener(next);
        }
        return next;
    };
    const current = async () => apply((await storage?.get(KEY).catch(() => ({})) as Record<string, unknown> | undefined)?.[KEY]);
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
        if (KEY in changes) apply(changes[KEY].newValue);
    };
    storage?.onChanged?.addListener(changed);
    return {
        current,
        async retain(value: number) {
            apply(value);
            const save = async () => {
                const latest = await current();
                if (latest) await storage?.set({ [KEY]: latest });
            };
            try {
                if (locks) await locks.request(KEY, save);
                else await save();
            } catch { /* Keep the deadline in this page if shared storage is unavailable. */ }
        },
        subscribe(listener: (retryAt: number) => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        dispose() {
            storage?.onChanged?.removeListener(changed);
            listeners.clear();
        },
    };
}
