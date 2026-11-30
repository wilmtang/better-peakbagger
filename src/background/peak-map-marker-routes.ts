// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { LIVE_PEAKS_CANCEL, LIVE_PEAKS_REQUEST, livePeakBoxes, type LivePeakReply } from '../maps/standalone/peak-map-markers.ts';
import { PEAK_MAP_PAGE } from '../maps/standalone/peak-map-path.ts';
import { readRetryAt } from '../net/rate-limit.ts';
import { PEAKBAGGER_ORIGIN } from '../peakbagger/peakbagger-origin.ts';
import { fetchPeakbaggerResource } from '../peakbagger/peakbagger-request.ts';
import type { PeakbaggerRequestScheduler } from './peakbagger-request-scheduler.ts';
import { createPackagedPageMatcher } from './sender-policy.ts';

type Tab = chrome.tabs.Tab & { cookieStoreId?: string };
type SiteReply = { kind: string; text?: string; url?: string; redirected?: unknown; error?: { code?: unknown; retryAt?: unknown } };
interface Options {
    ext: typeof chrome;
    scheduler: PeakbaggerRequestScheduler;
    currentCooldown: () => Promise<{ retryAt: number } | null>;
    stopForCooldown: (value: unknown, signal: AbortSignal) => Promise<number>;
    isHelperTab: (id: number) => Promise<boolean>;
    requestThroughPage: (tabId: number, url: string, options: { kind: 'markers'; signal: AbortSignal }) => Promise<SiteReply>;
    runBounded: <T>(operation: (signal: AbortSignal) => Promise<T>, signal: AbortSignal) => Promise<T>;
    fetchResource?: typeof fetchPeakbaggerResource;
    now?: () => number;
}
interface Owner { id: string; documentId: string | undefined; controller: AbortController }

const VERIFY = { kind: 'verify' } as const;
const UNAVAILABLE = { kind: 'unavailable' } as const;
const CANCELLED = { kind: 'cancelled' } as const;
const needsVerification = (code: unknown) => code === 'cloudflare' || code === 'signed-out';
const VIEWPORT_INTERVAL = 1000;
const REQUEST_ID = /^[0-9a-f-]{36}$/i;

// A view uses the current browser session and returns only bounded marker XML.
// Same-origin recovery can borrow a user tab, never a capture-owned helper.
export function createPeakMapMarkerRoutes({
    ext, scheduler, currentCooldown, stopForCooldown, isHelperTab, requestThroughPage, runBounded,
    fetchResource = fetchPeakbaggerResource, now = Date.now,
}: Options) {
    const isMap = createPackagedPageMatcher(ext, [PEAK_MAP_PAGE]);
    const requests = new Map<number, Owner>();
    let nextViewportAt = 0;
    let reading = false;

    function forget(tabId: number) {
        requests.get(tabId)?.controller.abort();
        requests.delete(tabId);
    }

    function siteMatches(candidate: Tab, source: Tab) {
        return Number.isInteger(candidate.id) && candidate.windowId === source.windowId
            && candidate.incognito === source.incognito && candidate.cookieStoreId === source.cookieStoreId
            && !candidate.discarded && !candidate.frozen && candidate.status === 'complete'
            && (candidate.pendingUrl == null || candidate.pendingUrl === candidate.url)
            && candidate.url?.startsWith(PEAKBAGGER_ORIGIN + '/');
    }

    async function existingPage(source: Tab) {
        const candidates = await ext.tabs.query({ windowId: source.windowId, url: PEAKBAGGER_ORIGIN + '/*' });
        for (const candidate of candidates) {
            if (siteMatches(candidate, source) && !await isHelperTab(candidate.id as number)) return candidate;
        }
        return null;
    }

    async function readFromPage(candidate: Tab, source: Tab, url: string, signal: AbortSignal) {
        const siteId = candidate.id as number;
        const stillMatches = async () => {
            const tab = await ext.tabs.get(siteId).catch(() => null);
            return tab && siteMatches(tab, source) && tab.url === candidate.url && !await isHelperTab(siteId);
        };
        if (signal.aborted || !await stillMatches() || signal.aborted) return null;
        let response: SiteReply;
        try {
            response = await requestThroughPage(siteId, url, { kind: 'markers', signal });
        } catch (error) {
            if (signal.aborted || !await stillMatches()) return null;
            throw error;
        }
        if (response.error?.code === 'rate-limit') return response;
        return !signal.aborted && await stillMatches() ? response : null;
    }

    async function readViewport(source: Tab, boxes: ReturnType<typeof livePeakBoxes>, preferTab: boolean,
        signal: AbortSignal, retainRateLimit: (value: unknown) => Promise<number>): Promise<LivePeakReply> {
        const canUseExtensionSession = source.incognito === false
            && (source.cookieStoreId === undefined || source.cookieStoreId === 'firefox-default');
        let page = !canUseExtensionSession || preferTab ? await existingPage(source) : null;
        if (!canUseExtensionSession && !page) return VERIFY;
        const documents: string[] = [];
        for (const { url } of boxes) {
            if (signal.aborted) return CANCELLED;
            let reply = page ? await readFromPage(page, source, url, signal) : null;
            if (!signal.aborted && !reply && canUseExtensionSession) {
                page = null;
                reply = await fetchResource(url, {
                    kind: 'markers', signal, timeoutMs: 8000, init: { redirect: 'error', headers: { Accept: 'text/xml' } },
                });
            }
            if (!signal.aborted && !page && needsVerification(reply?.error?.code)) {
                page = await existingPage(source);
                if (!page) return VERIFY;
                reply = await readFromPage(page, source, url, signal);
            }
            const code = reply?.error?.code;
            // A refusal from either transport belongs to the shared quota.
            if (code === 'rate-limit') return { kind: 'limited', retryAt: await retainRateLimit(reply?.error?.retryAt) };
            if (signal.aborted) return CANCELLED;
            if (!reply || needsVerification(code)) return VERIFY;
            if (reply.kind !== 'ok' || reply.url !== url || reply.redirected !== false || typeof reply.text !== 'string') return UNAVAILABLE;
            documents.push(reply.text);
        }
        return { kind: 'ready', documents, viaTab: page !== null };
    }

    async function handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<LivePeakReply> {
        const input = message as { type?: unknown; id?: unknown; view?: unknown; preferTab?: unknown; retry?: unknown } | null;
        const source = sender.tab as Tab | undefined;
        if (!isMap(sender) || !source || typeof source.id !== 'number' || !Number.isInteger(source.windowId)
            || typeof input?.id !== 'string' || !REQUEST_ID.test(input.id)) return UNAVAILABLE;
        const tabId = source.id;
        if (input.type === LIVE_PEAKS_CANCEL) {
            const current = requests.get(tabId);
            if (current?.id === input.id && current.documentId === sender.documentId) forget(tabId);
            return CANCELLED;
        }
        if (input.type !== LIVE_PEAKS_REQUEST) return UNAVAILABLE;
        const boxes = livePeakBoxes(input.view);
        if (!boxes.length) return UNAVAILABLE;
        forget(tabId);
        const owner: Owner = { id: input.id, documentId: sender.documentId, controller: new AbortController() };
        requests.set(tabId, owner);
        try {
            return await runBounded<LivePeakReply>(async ownerSignal => {
                const cooldown = await currentCooldown();
                if (ownerSignal.aborted) return CANCELLED;
                if (cooldown) return { kind: 'limited', retryAt: cooldown.retryAt };
                const shared = scheduler.state();
                if (shared.stopped) {
                    // An expired rate limit can resume. A capture challenge
                    // stays paused until the user explicitly retries.
                    const rateStopped = (shared.reason as { code?: unknown } | null)?.code === 'rate-limit';
                    if (!rateStopped && input.retry !== true) return VERIFY;
                    if (!scheduler.resume()) return { kind: 'busy', retryAt: now() + VIEWPORT_INTERVAL };
                }
                return scheduler.run<LivePeakReply>(async signal => {
                    if (signal.aborted) return CANCELLED;
                    const time = now();
                    if (reading || nextViewportAt > time) return { kind: 'busy', retryAt: reading ? time + VIEWPORT_INTERVAL : nextViewportAt };
                    nextViewportAt = time + VIEWPORT_INTERVAL;
                    reading = true;
                    try {
                        return await runBounded(activeSignal => readViewport(source, boxes, input.preferTab === true, activeSignal,
                            value => stopForCooldown(value, signal)), signal);
                    } finally { reading = false; }
                }, { signal: ownerSignal });
            }, owner.controller.signal);
        } catch (error) {
            if (owner.controller.signal.aborted) return CANCELLED;
            const failure = error as { code?: unknown; retryAt?: unknown } | null;
            if (failure?.code === 'rate-limit') {
                const cooldown = await runBounded(() => currentCooldown(), owner.controller.signal).catch(() => null);
                return { kind: 'limited', retryAt: cooldown?.retryAt ?? readRetryAt(failure.retryAt, now()) ?? now() + 60_000 };
            }
            return needsVerification(failure?.code) ? VERIFY : UNAVAILABLE;
        } finally {
            if (requests.get(tabId) === owner) requests.delete(tabId);
        }
    }

    return { handle, forget };
}
