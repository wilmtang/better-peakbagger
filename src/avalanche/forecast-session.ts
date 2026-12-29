// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { requestDeadline } from '../net/request-deadline.ts';
import { readBoundedResponseText } from '../net/bounded-text.ts';
import { cancelResponseBody, rateLimitError } from '../net/rate-limit.ts';
import { nextForecastChange, type ForecastZone } from './forecast-core.ts';
import type { ForecastCountry } from './forecast-coverage.ts';
import { FORECAST_LIMITS, FORECAST_PROVIDERS, type ForecastProvider } from './forecast-providers.ts';

type FailureCode = 'rate-limit' | 'mismatch' | 'overflow' | 'invalid-response' | 'service';
interface Part { provider: ForecastProvider; zones: ForecastZone[]; at: number | null; error: FailureCode | null; attemptedAt: number | null; retryAt: number; request: Promise<void> | null; asked: boolean; }
export interface ForecastSessionOptions {
    document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
    fetchImpl: typeof fetch;
    /** Zones, validity or status may have changed; read them again. */
    onChange(): void;
    now?: () => number; refreshMs?: number; failedMs?: number; expiredMs?: number; timeoutMs?: number;
    providers?: readonly ForecastProvider[];
}
export type ForecastSession = ReturnType<typeof createForecastSession>;

const failure = (error: unknown): FailureCode => {
    const code = (error as { code?: string } | null)?.code;
    return code === 'rate-limit' || code === 'mismatch' || code === 'overflow' || code === 'invalid-response' ? code
        : code === 'response-too-large' ? 'overflow' : 'service';
};

// Owns the page's only copy of the forecasts. Providers load, fail, wait and
// refresh separately: trouble with one never hides or delays the other.
export function createForecastSession({ document: doc, fetchImpl, onChange, now = Date.now, refreshMs = 1800000, failedMs = 300000, expiredMs = 120000,
    timeoutMs = 20000, providers = FORECAST_PROVIDERS }: ForecastSessionOptions) {
    const parts = providers.map((provider): Part => ({ provider, zones: [], at: null, error: null, attemptedAt: null, retryAt: 0, request: null, asked: false }));
    let enabled = false, disposed = false, timer: ReturnType<typeof setTimeout> | null = null, controller = new AbortController();

    async function read(url: string, signal: AbortSignal): Promise<unknown> {
        const deadline = requestDeadline.createRequestDeadline(timeoutMs);
        const abort = () => deadline.abort();
        signal.addEventListener('abort', abort, { once: true });
        let response: Response | undefined;
        try {
            signal.throwIfAborted();
            // 'no-cache' lets the browser revalidate with the feed's own ETag.
            response = await deadline.run(fetchImpl(url, { signal: deadline.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-cache' }));
            if (response.status === 429) { const limited = rateLimitError('Avalanche forecast', response); limited.retryAt ||= Date.now() + 300000; throw limited; }
            if (!response.ok) throw Object.assign(new Error('Forecast service failed.'), { code: 'service' });
            const body = await deadline.run(readBoundedResponseText(response, { maxBytes: FORECAST_LIMITS.bytes, signal: deadline.signal, label: 'Forecast response' }));
            try { return JSON.parse(body); } catch { throw Object.assign(new Error('Invalid forecast response.'), { code: 'invalid-response' }); }
        } finally { cancelResponseBody(response); deadline.clear(); signal.removeEventListener('abort', abort); }
    }
    async function download({ urls, read: parse }: ForecastProvider, signal: AbortSignal): Promise<ForecastZone[]> {
        const once = async () => {
            const replies = await Promise.allSettled(urls.map(url => read(url, signal)));
            // One reply's rate limit covers the provider, whichever reply failed first.
            const errors = replies.flatMap(reply => reply.status === 'rejected' ? [reply.reason as { retryAt?: number }] : []);
            if (errors.length) throw errors.sort((a, b) => (b.retryAt || 0) - (a.retryAt || 0))[0];
            return parse(replies.map(reply => (reply as PromiseFulfilledResult<unknown>).value));
        };
        // An update can land between a provider's replies. Read the set once more.
        try { return await once(); } catch (error) { if (failure(error) !== 'mismatch') throw error; return once(); }
    }
    const dueAt = (part: Part) => {
        const last = part.attemptedAt;
        if (last === null) return part.retryAt;
        // The next bulletin replaces an ending one, so ask soon after the first
        // expiry since the last attempt. Later attempts keep the usual pace.
        const ended = part.error ? Infinity : Math.min(...part.zones.map(zone => zone.expiresAt ?? 0).filter(at => at > last)) + expiredMs;
        return Math.max(part.retryAt, Math.min(ended, last + (part.error ? failedMs : refreshMs)));
    };
    const running = () => enabled && !disposed && doc.visibilityState !== 'hidden';
    const zones = () => parts.flatMap(part => part.zones);

    function schedule() {
        clearTimeout(timer!); timer = null;
        if (!running()) return;
        // A part being loaded schedules again when it settles.
        const at = Math.min(nextForecastChange(zones(), now()) ?? Infinity, ...parts.filter(part => !part.request).map(dueAt));
        if (Number.isFinite(at)) timer = setTimeout(() => { timer = null; onChange(); check(); }, Math.max(1000, Math.min(refreshMs, at - now())));
    }
    function load(part: Part) {
        const { signal } = controller;
        part.attemptedAt = now();
        part.request = download(part.provider, signal).then(next => {
            if (!signal.aborted) Object.assign(part, { zones: next, at: now(), error: null });
        }, error => {
            if (!signal.aborted) Object.assign(part, { error: failure(error), retryAt: Math.max(part.retryAt, (error as { retryAt?: number } | null)?.retryAt || 0) });
        }).then(() => {
            if (signal.aborted) return;
            part.request = null; part.asked = false; onChange(); schedule();
        });
    }
    function check() {
        if (!running()) return;
        const due = parts.filter(part => !part.request && dueAt(part) <= now());
        due.forEach(load);
        if (due.length) onChange();
        schedule();
    }
    const cancel = () => {
        clearTimeout(timer!); timer = null;
        controller.abort(); controller = new AbortController();
        // A cancelled load is not an attempt; the last answer keeps its age.
        for (const part of parts) if (part.request) { part.request = null; part.asked = false; part.attemptedAt = part.at; }
    };
    const visibility = () => {
        // Validity can have lapsed while the tab was hidden or frozen.
        if (running()) { onChange(); check(); } else { clearTimeout(timer!); timer = null; }
    };
    const covering = (areas: readonly (readonly number[])[]) => parts.filter(part => !areas.length || areas.some(area => part.provider.covers(area)));
    // Automatic retries stay quiet: a known failure remains the answer.
    const unanswered = (part: Part) => part.at === null && !part.error;
    doc.addEventListener('visibilitychange', visibility);
    return {
        update(next: { enabled: boolean }) {
            if (disposed || enabled === next.enabled) return;
            enabled = next.enabled;
            if (enabled) check(); else cancel();
        },
        /** Retry where these areas show trouble, for every failed provider;
         *  otherwise Reload, for the providers they need. */
        retry(...areas: (readonly number[])[]) {
            if (!running()) return;
            const near = covering(areas), wanted = near.some(part => part.error) ? parts.filter(part => part.error) : near;
            for (const part of wanted) if (part.retryAt <= now()) {
                part.asked = true;
                if (part.at === null) part.error = null;
                if (!part.request) part.attemptedAt = null;
            }
            check(); onChange();
        },
        zones,
        /** Only providers that could cover one of the areas count, so a US failure is
         *  never reported over British Columbia. */
        status(...areas: (readonly number[])[]) {
            const relevant = covering(areas), failed = relevant.filter(part => part.error), missing = failed.filter(part => part.at === null);
            const waits = failed.map(part => part.retryAt > now() ? part.retryAt : 0);
            return { pending: relevant.some(unanswered), retrying: relevant.some(part => part.asked && part.request !== null),
                failed: failed.map(part => part.provider), missing: missing.map(part => part.provider),
                /** Missing, also while Retry asks for them again. */
                unloaded: relevant.filter(part => part.at === null && (part.error || part.asked)).map(part => part.provider),
                partial: missing.length > 0 && relevant.some(part => part.at !== null),
                /** When Retry could next help; zero while any failed provider would answer it now. */
                retryAt: waits.length ? Math.min(...waits) : 0 };
        },
        cooldowns: (): Partial<Record<ForecastCountry, number>> => Object.fromEntries(parts.filter(part => part.retryAt > now()).map(part => [part.provider.id, part.retryAt])),
        /** Deadlines another page or map already received. */
        adopt(cooldowns: Partial<Record<ForecastCountry, number>>) {
            for (const part of parts) {
                const until = cooldowns[part.provider.id] || 0;
                if (until > part.retryAt) { part.retryAt = until; if (until > now() && part.at === null) part.error = 'rate-limit'; }
            }
        },
        /** Resolves once every provider covering the bounds has a first answer.
         *  A refresh never blocks it. */
        async ready(signal: AbortSignal, bounds?: readonly number[]): Promise<void> {
            const closed = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            if (!signal.aborted) await Promise.race([closed, Promise.all(covering(bounds ? [bounds] : []).filter(unanswered).map(part => part.request))]);
        },
        dispose() { disposed = true; enabled = false; cancel(); doc.removeEventListener('visibilitychange', visibility); },
    };
}
