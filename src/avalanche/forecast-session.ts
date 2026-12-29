// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { requestDeadline } from '../net/request-deadline.ts';
import { readBoundedResponseText } from '../net/bounded-text.ts';
import { cancelResponseBody, rateLimitError } from '../net/rate-limit.ts';
import { FORECAST_LIMITS, FORECAST_SOURCES, nextForecastChange, readCanadianForecasts, readUSForecasts,
    type ForecastCountry, type ForecastZone } from './forecast-core.ts';

type FailureCode = 'rate-limit' | 'mismatch' | 'overflow' | 'invalid-response' | 'service';
interface Part { zones: ForecastZone[]; at: number | null; error: FailureCode | null; attemptedAt: number | null; retryAt: number; }
export interface ForecastSessionOptions {
    document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
    fetchImpl: typeof fetch;
    /** Zones, validity or status may have changed; read them again. */
    onChange(): void;
    now?: () => number; refreshMs?: number; failedMs?: number; timeoutMs?: number;
    sources?: Readonly<Record<ForecastCountry, { enabled: boolean; urls: readonly string[] }>>;
}
export type ForecastSession = ReturnType<typeof createForecastSession>;

const failure = (error: unknown): FailureCode => {
    const code = (error as { code?: string } | null)?.code;
    return code === 'rate-limit' || code === 'mismatch' || code === 'overflow' || code === 'invalid-response' ? code
        : code === 'response-too-large' ? 'overflow' : 'service';
};

// Owns the page's only copy of the forecasts. Requests cover a whole country,
// so a provider never learns the viewed area, peak or route.
export function createForecastSession({ document: doc, fetchImpl, onChange, now = Date.now, refreshMs = 1800000, failedMs = 300000,
    timeoutMs = 20000, sources = FORECAST_SOURCES }: ForecastSessionOptions) {
    const countries = (Object.keys(sources) as ForecastCountry[]).filter(id => sources[id].enabled);
    const parts = Object.fromEntries(countries.map(id => [id, { zones: [], at: null, error: null, attemptedAt: null, retryAt: 0 }])) as unknown as Record<ForecastCountry, Part>;
    let enabled = false, disposed = false, timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null, loading: Promise<void> | null = null;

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
    async function download(id: ForecastCountry, signal: AbortSignal): Promise<ForecastZone[]> {
        const once = async () => {
            const bodies = await Promise.all(sources[id].urls.map(url => read(url, signal)));
            return id === 'ca' ? readCanadianForecasts(bodies[0], bodies[1], bodies[2]) : readUSForecasts(bodies[0]);
        };
        // An update can land between Canada's three replies. Read the set once more.
        try { return await once(); } catch (error) { if (failure(error) !== 'mismatch') throw error; return once(); }
    }
    const dueAt = (part: Part) => part.attemptedAt === null ? Math.max(part.retryAt, 0) : Math.max(part.retryAt, part.attemptedAt + (part.error ? failedMs : refreshMs));
    const running = () => enabled && !disposed && doc.visibilityState !== 'hidden';
    const zones = () => countries.flatMap(id => parts[id].zones);

    function schedule() {
        clearTimeout(timer!); timer = null;
        if (!running()) return;
        const at = Math.min(nextForecastChange(zones(), now()) ?? Infinity, ...countries.map(id => dueAt(parts[id])));
        // While a load is pending, its completion schedules the next check.
        if (loading || !Number.isFinite(at)) return;
        timer = setTimeout(() => { timer = null; onChange(); check(); }, Math.max(1000, Math.min(refreshMs, at - now())));
    }
    function load(ids: ForecastCountry[]) {
        const request = new AbortController(); controller = request;
        for (const id of ids) parts[id].attemptedAt = now();
        const owned = Promise.all(ids.map(async id => {
            const part = parts[id];
            try {
                const next = await download(id, request.signal);
                if (request.signal.aborted) return;
                Object.assign(part, { zones: next, at: now(), error: null });
            } catch (error) {
                if (request.signal.aborted) return;
                part.error = failure(error);
                part.retryAt = Math.max(part.retryAt, (error as { retryAt?: number }).retryAt || 0);
            }
            // Each country appears as soon as it is complete.
            if (loading === owned && ids.length > 1) onChange();
        })).then(() => {
            if (request.signal.aborted || loading !== owned) return;
            loading = null; controller = null;
            onChange(); schedule();
        });
        loading = owned;
        onChange();
    }
    function check() {
        if (!running() || loading) { schedule(); return; }
        const due = countries.filter(id => dueAt(parts[id]) <= now());
        if (due.length) load(due); else schedule();
    }
    const cancel = () => {
        clearTimeout(timer!); timer = null;
        if (!loading) return;
        controller?.abort(); controller = null; loading = null;
        for (const id of countries) if (parts[id].at === null || parts[id].at! < (parts[id].attemptedAt ?? 0)) parts[id].attemptedAt = parts[id].at;
    };
    const visibility = () => {
        // Validity can have lapsed while the tab was hidden or frozen.
        if (running()) { onChange(); check(); } else { clearTimeout(timer!); timer = null; }
    };
    doc.addEventListener('visibilitychange', visibility);
    return {
        update(next: { enabled: boolean; retryAt?: number }) {
            for (const id of countries) parts[id].retryAt = Math.max(parts[id].retryAt, next.retryAt || 0);
            if (disposed || enabled === next.enabled) return;
            enabled = next.enabled;
            if (enabled) check(); else cancel();
        },
        retry() { if (!running() || loading) return; for (const id of countries) if (parts[id].error) parts[id].attemptedAt = null; check(); },
        zones,
        status() {
            const failed = countries.filter(id => parts[id].error);
            return { pending: loading !== null, failed, loaded: countries.filter(id => parts[id].at !== null),
                saved: failed.some(id => parts[id].at !== null), retryAt: Math.max(0, ...countries.map(id => parts[id].retryAt)) };
        },
        /** Resolves when no first answer is outstanding. A refresh never blocks it. */
        async ready(signal: AbortSignal): Promise<void> {
            while (loading && !signal.aborted && countries.some(id => parts[id].at === null && !parts[id].error)) {
                await Promise.race([loading, new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))]);
            }
        },
        dispose() { disposed = true; enabled = false; cancel(); doc.removeEventListener('visibilitychange', visibility); },
    };
}
