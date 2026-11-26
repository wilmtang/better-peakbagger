// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — pure Open-Meteo customer-key contract.
//
// Open-Meteo's paid plans use the same API syntax as the free service on a
// `customer-` prefixed host with an `apikey` query parameter
// (https://open-meteo.com/en/pricing). This module owns that mapping and the
// key's file/storage boundary. It has no DOM or extension-API dependency so
// the worker, Settings, the settings-file transfer and tests share one copy.
//
// Only counted data endpoints are keyed. The model-update metadata API
// (`/data/<domain>/static/meta.json`) is not counted toward plan limits, so it
// keeps using the free host directly and never carries the key.

const KEY_MIN = 8;

// Non-secret `storage.local` flag set beside a saved key. Content scripts read
// only this to decide whether to route through the worker. The key itself
// lives in `open-meteo-auth.ts` and is read only by the worker.
export const OPEN_METEO_FLAG_KEY = 'bpbOpenMeteoKeyed';
// Worker route for a keyed request, sent from Peakbagger content scripts.
export const OPEN_METEO_FETCH_MESSAGE = 'OPEN_METEO_FETCH';
const KEY_MAX = 256;

// Exact free-service origins and paths the extension calls, each mapped to its
// customer host. Anything else is refused rather than guessed.
const KEYED_ROUTES: Readonly<Record<string, readonly string[]>> = Object.freeze({
    'api.open-meteo.com': Object.freeze(['/v1/forecast']),
    'archive-api.open-meteo.com': Object.freeze(['/v1/archive']),
    'historical-forecast-api.open-meteo.com': Object.freeze(['/v1/forecast']),
    'air-quality-api.open-meteo.com': Object.freeze(['/v1/air-quality']),
});

// Open-Meteo issues opaque keys. The boundary rejects whitespace, control and
// URL-reserved characters and unreasonable sizes without pretending to know a
// provider-managed format; Save still proves the key against Open-Meteo.
export const cleanOpenMeteoKey = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const key = value.trim();
    return key.length >= KEY_MIN && key.length <= KEY_MAX && /^[A-Za-z0-9._~-]+$/.test(key) ? key : null;
};

const parseFreeRoute = (value: unknown): URL | null => {
    if (typeof value !== 'string') return null;
    let url: URL;
    try { url = new URL(value); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    if (!KEYED_ROUTES[url.hostname]?.includes(url.pathname) || url.searchParams.has('apikey')) return null;
    return url;
};

// True for a free-service data request that a saved key would upgrade.
export const isKeyedOpenMeteoUrl = (value: unknown): boolean => parseFreeRoute(value) !== null;

// Which Open-Meteo API a keyed request uses. Plans differ by API (the
// historical APIs need a higher tier), so declines are tracked per route.
export type OpenMeteoRoute = 'forecast' | 'history' | 'air-quality';
const ROUTE_BY_HOST: Readonly<Record<string, OpenMeteoRoute>> = Object.freeze({
    'api.open-meteo.com': 'forecast',
    'archive-api.open-meteo.com': 'history',
    'historical-forecast-api.open-meteo.com': 'history',
    'air-quality-api.open-meteo.com': 'air-quality',
});
export const OPEN_METEO_ROUTE_LABELS: Readonly<Record<OpenMeteoRoute, string>> = Object.freeze({
    forecast: 'forecasts',
    history: 'ascent-day history',
    'air-quality': 'air quality',
});
export const openMeteoRoute = (value: unknown): OpenMeteoRoute | null => {
    const url = parseFreeRoute(value);
    return url ? ROUTE_BY_HOST[url.hostname] ?? null : null;
};
export const isOpenMeteoRoute = (value: unknown): value is OpenMeteoRoute =>
    typeof value === 'string' && Object.hasOwn(OPEN_METEO_ROUTE_LABELS, value);

// The customer URL for a free-service data request, or null when the request
// is not one of the keyed routes. The key is appended last; callers must never
// log or return this URL.
export const customerOpenMeteoUrl = (value: unknown, key: unknown): string | null => {
    const url = parseFreeRoute(value);
    const cleaned = cleanOpenMeteoKey(key);
    if (!url || !cleaned) return null;
    url.hostname = `customer-${url.hostname}`;
    url.searchParams.set('apikey', cleaned);
    return url.href;
};

// A one-call request used only to check a key on Save: one variable, one
// location, one day. It counts as a single API call on the user's plan.
export const OPEN_METEO_KEY_CHECK_URL = 'https://api.open-meteo.com/v1/forecast?latitude=0&longitude=0&hourly=temperature_2m&forecast_days=1&timezone=GMT';

// Open-Meteo's error body is `{"error": true, "reason": "..."}`. A short,
// single-line reason is safe to show in Settings as plain text. Pass the key
// so a reason that ever echoes it is redacted before it is stored or shown.
export const openMeteoErrorReason = (body: unknown, key?: string | null): string | null => {
    if (typeof body !== 'string' || body.length > 4096) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { return null; }
    const reason = parsed && typeof parsed === 'object' ? (parsed as { reason?: unknown }).reason : null;
    if (typeof reason !== 'string') return null;
    let line = reason.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (key) line = line.split(key).join('…');
    return line ? line.slice(0, 200) : null;
};

// Whether a keyed response means Open-Meteo declined the key or the plan for
// this request. Only these are recorded for Settings and briefly skipped.
export const isDeclinedKeyResponse = (status: number, reason: string | null): boolean =>
    status === 401 || status === 402 || status === 403
    || (status === 400 && !!reason && /\bapi ?key\b|apikey|\bkey\b|subscription|\bplan\b/i.test(reason));

// Whether a keyed response should be repeated once on the free service. Any
// 400–403 qualifies, because Open-Meteo's wording for an expired key or a plan
// without this API is not pinned: an unrecognised decline must not surface as
// "this model has no data". A genuine bad request then costs one extra free
// request, which answers it the same way. 429 and 5xx pass through unchanged.
export const shouldUseFreeService = (status: number): boolean => status >= 400 && status <= 403;

export const openMeteoKey = {
    KEY_MIN,
    KEY_MAX,
    FLAG_KEY: OPEN_METEO_FLAG_KEY,
    FETCH_MESSAGE: OPEN_METEO_FETCH_MESSAGE,
    KEYED_HOSTS: Object.freeze(Object.keys(KEYED_ROUTES)),
    CHECK_URL: OPEN_METEO_KEY_CHECK_URL,
    clean: cleanOpenMeteoKey,
    isKeyedUrl: isKeyedOpenMeteoUrl,
    customerUrl: customerOpenMeteoUrl,
    errorReason: openMeteoErrorReason,
    isDeclined: isDeclinedKeyResponse,
    shouldUseFreeService,
    route: openMeteoRoute,
    isRoute: isOpenMeteoRoute,
    ROUTE_LABELS: OPEN_METEO_ROUTE_LABELS,
};
