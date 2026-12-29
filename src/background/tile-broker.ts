// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// The worker half shared by the permissioned tile brokers. Each provider keeps
// its own URL, credentials and failure policy; this owns who may ask, how large
// an answer may be, and how a user is asked for access.
import type { RequestDeadline } from '../net/request-deadline.ts';

export interface TileSender {
    id?: string;
    tab?: { id?: number; windowId?: number; url?: string; incognito?: boolean };
    frameId?: number;
    url?: string;
}
type OwnedSender = TileSender & { tab: { id: number; windowId?: number; url?: string; incognito?: boolean } };
export type SenderCheck = (sender: chrome.runtime.MessageSender) => boolean;
export interface TileSenderChecks {
    isPeakbaggerSender: SenderCheck;
    isStandaloneSender?: SenderCheck;
    isTerrainSender?: SenderCheck;
}

export const MAX_TILE_JOBS = 16;
const MAX_TILE_BYTES = 1048576;

export function createTileJobs({ isPeakbaggerSender, isStandaloneSender = () => false, isTerrainSender = () => false }: TileSenderChecks) {
    const jobs = new Map<string, RequestDeadline>();
    const validSender = (sender: TileSender | null | undefined): sender is OwnedSender => {
        const actual = sender as chrome.runtime.MessageSender;
        return !!sender && typeof sender.tab?.id === 'number' && Number.isInteger(sender.tab.id)
            && (isStandaloneSender(actual) || isPeakbaggerSender(actual) || isTerrainSender(actual));
    };
    const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9-]{1,80}$/i.test(value);
    const key = (message: Record<string, unknown>, sender: OwnedSender) => `${sender.tab.id}:${sender.frameId || 0}:${String(message.requestId)}`;
    return {
        jobs,
        /** The job's key, or null when this sender may not ask. */
        owner: (message: Record<string, unknown>, sender: TileSender | null | undefined) =>
            validSender(sender) && validId(message.requestId) ? key(message, sender) : null,
        cancel(message: Record<string, unknown>, sender: TileSender): { ok: true } {
            if (validSender(sender) && validId(message.requestId)) jobs.get(key(message, sender))?.abort();
            return { ok: true };
        },
        cancelTab(tabId: number) { for (const [id, deadline] of jobs) if (id.startsWith(`${tabId}:`)) deadline.abort(); },
        cancelAll() { for (const deadline of jobs.values()) deadline.abort(); },
    };
}

/** Reads one bounded PNG as base64. Null means it was refused; '' means the
 *  provider answered with no image at all. */
export async function readTilePng(response: Response, deadline: RequestDeadline, accept: (width: number, height: number) => boolean): Promise<string | null> {
    if (Number(response.headers.get('content-length')) > MAX_TILE_BYTES) return null;
    if (!response.body) return '';
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let length = 0;
    try {
        while (true) {
            const chunk = await deadline.run(reader.read());
            if (chunk.done) break;
            length += chunk.value.length;
            if (length > MAX_TILE_BYTES) return null;
            chunks.push(chunk.value);
        }
    } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
    if (!length) return '';
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const view = new DataView(bytes.buffer);
    if (length < 24 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
        || !accept(view.getUint32(16), view.getUint32(20)) || deadline.signal?.aborted) return null;
    let encoded = '';
    for (let i = 0; i < length; i += 8192) encoded += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(encoded);
}

export function createTilePermission({ ext, permission, page, isPeakbaggerSender }: {
    ext: typeof chrome; permission: { origins: string[] }; page: string; isPeakbaggerSender: SenderCheck;
}) {
    const setupTabs = new Map<number, number>();
    return {
        async request(_message: Record<string, unknown>, sender: TileSender): Promise<{ ok: boolean; code?: string }> {
            const sourceTab = sender?.tab, sourceTabId = sourceTab?.id;
            if (!sender || !isPeakbaggerSender(sender as chrome.runtime.MessageSender)
                || !sourceTab || typeof sourceTabId !== 'number' || !Number.isInteger(sourceTabId)) return { ok: false };
            // Keep the trusted click's activation: no await before the prompt.
            try { return { ok: await ext.permissions.request(permission) }; }
            catch {
                // Firefox does not propagate a web-page click's activation to the
                // worker. A packaged page provides its own explicit Allow click.
                const url = ext.runtime.getURL(`${page}?tab=${sourceTabId}`);
                try {
                    const existing = setupTabs.get(sourceTabId);
                    let tab: chrome.tabs.Tab | null = null;
                    if (existing) {
                        try { tab = await ext.tabs.get(existing); } catch { /* Closed setup. */ }
                        if (tab?.url !== url) tab = null;
                    }
                    if (tab && existing !== undefined) await ext.tabs.update(tab.id ?? existing, { active: true });
                    else {
                        tab = await ext.tabs.create({ url, active: true, windowId: sourceTab.windowId });
                        if (typeof tab.id === 'number') setupTabs.set(sourceTabId, tab.id);
                    }
                    return { ok: false, code: 'permission-setup-opened' };
                } catch { return { ok: false }; }
            }
        },
        forgetTab(tabId: number) {
            setupTabs.delete(tabId);
            for (const [owner, setup] of setupTabs) if (setup === tabId) setupTabs.delete(owner);
        },
    };
}
