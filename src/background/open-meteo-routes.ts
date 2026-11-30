// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — worker-owned Open-Meteo customer key.
//
// Weather cards run as content scripts inside Peakbagger pages. A customer
// key travels in the request URL (`&apikey=`), so, like the GitHub token and
// the ImgBB key's worker uploads, it is handled only here: a keyed request is
// never made from, or visible to, the Peakbagger page's scripts. The card sends
// the ordinary free-service URL; the worker — the only reader of the key —
// rewrites it to the matching customer host, fetches with no credentials or
// referrer, and returns only the status, the headers the clients read and the
// bounded body. The keyed URL never leaves this module.
//
// Settings saves a key only after Open-Meteo accepts it. If Open-Meteo later
// declines a keyed request (expired key, a plan without that API), the card
// repeats it on the free service and Settings shows why. A declined API is
// then skipped for this key for a while, so a key that keeps failing does not
// double every request; an accepted request to that API clears the note.

import { openMeteoAuth as OpenMeteoAuth, type OpenMeteoKeyStore } from '../weather/open-meteo-auth.ts';
import { openMeteoKey as Key } from '../weather/open-meteo-key.ts';
import { requestDeadline } from '../net/request-deadline.ts';
import { readBoundedResponseText } from '../net/bounded-text.ts';
import { cancelResponseBody } from '../net/rate-limit.ts';
import { createPackagedPageMatcher } from './sender-policy.ts';
import { PEAK_MAP_PAGE } from '../maps/standalone/peak-map-path.ts';

type Sender = chrome.runtime.MessageSender;
type Message = Record<string, unknown> & { type?: string };

export interface OpenMeteoRouteOptions {
    ext: typeof chrome;
    isPeakbaggerSender: (sender: Sender) => boolean;
    keyStore?: OpenMeteoKeyStore;
    fetchFn?: typeof globalThis.fetch;
    now?: () => number;
    timeoutMs?: number;
}

// Matches the largest client limit (Summit Cloud Cover profiles).
const MAX_BODY_BYTES = 1024 * 1024;
// Shorter than the clients' 15 s so a slow decline still leaves the free
// retry time to answer within the card's own deadline.
const KEYED_TIMEOUT_MS = 10_000;
const DECLINE_COOLDOWN_MS = 30 * 60_000;
const FORWARDED_HEADERS = Object.freeze(['content-type', 'retry-after']);

const forbidden = () => ({ ok: false as const, error: { code: 'forbidden' } });

export function createOpenMeteoRoutes({
    ext,
    isPeakbaggerSender,
    keyStore = OpenMeteoAuth.keyStore,
    fetchFn = (...args) => globalThis.fetch(...args),
    now = Date.now,
    timeoutMs = KEYED_TIMEOUT_MS,
}: OpenMeteoRouteOptions) {
    if (!ext || typeof isPeakbaggerSender !== 'function' || !keyStore?.read) {
        throw new TypeError('Open-Meteo routes require extension and storage dependencies');
    }
    const isPeakMapPage = createPackagedPageMatcher(ext, [PEAK_MAP_PAGE]);
    const isSettingsPage = createPackagedPageMatcher(ext, ['options/options.html']);
    // `${savedAt}|${route}` → time until which that API goes straight to the
    // free service. Worker memory only: a restart costs one more decline.
    const declinedUntil = new Map<string, number>();

    // One bounded exchange with a customer host. Every failure is classified
    // without echoing the URL, which carries the key.
    const exchange = async (url: string) => {
        const deadline = requestDeadline.createRequestDeadline(timeoutMs);
        let response: Response | undefined;
        try {
            response = await deadline.run(fetchFn(url, {
                credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: deadline.signal,
            }));
            const body = await deadline.run(readBoundedResponseText(response, {
                maxBytes: MAX_BODY_BYTES, signal: deadline.signal, label: 'Open-Meteo response',
            }));
            const headers: Record<string, string> = {};
            for (const name of FORWARDED_HEADERS) {
                const value = response.headers.get(name);
                if (value != null) headers[name] = value;
            }
            return { kind: 'response' as const, status: response.status, headers, body };
        } catch (error) {
            return { kind: requestDeadline.isTimeout(error) ? 'timeout' as const : 'network' as const };
        } finally {
            cancelResponseBody(response);
            deadline.clear();
        }
    };

    const status = async (_message: Message, sender: Sender) => {
        if (!isSettingsPage(sender)) return forbidden();
        const [stored, issue] = await Promise.all([keyStore.read(), keyStore.readIssue()]);
        return { ok: true, configured: !!stored, savedAt: stored?.savedAt || null, issue };
    };

    const saveKey = async (message: Message, sender: Sender) => {
        if (!isSettingsPage(sender)) return forbidden();
        const key = Key.clean(message.key);
        const url = key && Key.customerUrl(Key.CHECK_URL, key);
        if (!key || !url) {
            return { ok: false, error: { code: 'invalid-key', message: 'Enter the API key from Open-Meteo, with no spaces.' } };
        }
        const result = await exchange(url);
        if (result.kind !== 'response') {
            return { ok: false, error: { code: result.kind, message: result.kind === 'timeout'
                ? 'Open-Meteo took too long to check the key. Try again.'
                : 'Open-Meteo could not be reached to check the key. Check your connection and try again.' } };
        }
        if (result.status === 429) {
            return { ok: false, error: { code: 'rate-limit', message: 'Open-Meteo is limiting requests right now. Wait a few minutes, then save again.' } };
        }
        if (result.status >= 500) {
            return { ok: false, error: { code: 'service', message: 'Open-Meteo is unavailable right now, so the key could not be checked. Try again later.' } };
        }
        if (result.status < 200 || result.status >= 300) {
            const reason = Key.errorReason(result.body, key);
            return { ok: false, error: { code: 'rejected', message: reason
                ? `Open-Meteo didn’t accept this key: ${reason}`
                : 'Open-Meteo didn’t accept this key. Check it and try again.' } };
        }
        const saved = await keyStore.setKey(key, new Date(now()).toISOString());
        return { ok: true, ...saved };
    };

    const removeKey = async (_message: Message, sender: Sender) => {
        if (!isSettingsPage(sender)) return forbidden();
        await keyStore.clear();
        return { ok: true };
    };

    // `fallback: true` tells the card to repeat the request on the free
    // service: no key is saved, or Open-Meteo declined it. Network failures and
    // timeouts are not retried there; the card reports them as usual.
    const fetchKeyed = async (message: Message, sender: Sender) => {
        if (!isPeakbaggerSender(sender) && !(sender.tab && isPeakMapPage(sender))) return forbidden();
        const route = Key.route(message.url);
        if (!route) return { ok: false, error: { code: 'invalid-url' } };
        const record = await keyStore.read();
        const url = record && Key.customerUrl(message.url, record.key);
        if (!record || !url) return { ok: false, fallback: true, error: { code: 'not-configured' } };
        const cooldown = `${record.savedAt}|${route}`;
        if ((declinedUntil.get(cooldown) ?? 0) > now()) return { ok: false, fallback: true, error: { code: 'declined' } };
        const result = await exchange(url);
        if (result.kind !== 'response') return { ok: false, error: { code: result.kind } };
        if (Key.shouldUseFreeService(result.status)) {
            const reason = Key.errorReason(result.body, record.key);
            if (Key.isDeclined(result.status, reason)) {
                declinedUntil.set(cooldown, now() + DECLINE_COOLDOWN_MS);
                try {
                    await keyStore.recordIssue({ status: result.status, reason, route, at: new Date(now()).toISOString() }, record.key);
                } catch (error) {
                    console.error('Better Peakbagger: Open-Meteo key issue could not be recorded', error);
                }
            }
            return { ok: false, fallback: true, error: { code: 'declined' } };
        }
        if (result.status >= 200 && result.status < 300) {
            declinedUntil.delete(cooldown);
            try { await keyStore.clearIssue(route, record.key); } catch { /* The note is advisory. */ }
        }
        return { ok: true, status: result.status, headers: result.headers, body: result.body };
    };

    return {
        handlers: {
            OPEN_METEO_STATUS: status,
            OPEN_METEO_SAVE_KEY: saveKey,
            OPEN_METEO_REMOVE_KEY: removeKey,
            [Key.FETCH_MESSAGE]: fetchKeyed,
        },
    };
}
