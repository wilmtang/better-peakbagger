// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — ImgBB v1 upload client with a narrow response contract.
//
// An upload is not idempotent: ImgBB stores the image and hands back a URL, so
// a failure the client cannot classify is not merely an error to show — it
// decides whether the library records the photo as "outcome unknown" (and asks
// the user to check ImgBB) or silently resets it for a retry that would upload
// the same picture twice. Every failure below therefore states whether ImgBB
// definitely refused the image (`ambiguous: false`) or may already be holding
// it (`ambiguous: true`). When in doubt the client says so; a duplicate the
// user never learns about is the worse outcome.

import { requestDeadline as Deadline } from '../net/request-deadline.ts';
import { boundedText as BoundedText, type BoundedResponseLike } from '../net/bounded-text.ts';
import { rateLimitError } from '../net/rate-limit.ts';
import { cleanPhotoUrl as cleanHttpsUrl, PHOTO_URL_LIMIT as URL_LIMIT } from './photo-url.ts';

export interface ImgbbErrorOptions {
    status?: number | null;
    ambiguous?: boolean;
    cause?: unknown;
}

export interface ImgbbRemoteMetadata {
    providerId: string;
    url: string;
    displayUrl: string;
    viewerUrl: string;
    thumbnailUrl: string;
    mediumUrl: string | null;
    uploadedAt: string;
    expiresAt: string | null;
}

export interface ImgbbUploadResult {
    remote: ImgbbRemoteMetadata;
    deleteUrl: string;
    providerImage: {
        width: number;
        height: number;
        bytes: number;
    };
}

export interface ImgbbPublicError {
    code: string;
    message: string;
    ambiguous: boolean;
    status?: number;
}

export interface ImgbbResponseLike extends BoundedResponseLike {
    ok: boolean;
    status: number;
}

export type ImgbbFetch = (input: string, init?: RequestInit) => Promise<ImgbbResponseLike>;

export interface ImgbbFormDataLike {
    append(name: string, value: string): void;
    append(name: string, value: Blob, filename?: string): void;
}

export type ImgbbFormDataConstructor = new () => ImgbbFormDataLike;

export interface ImgbbUploadOptions {
    fetch?: ImgbbFetch;
    key?: unknown;
    blob?: unknown;
    name?: unknown;
    signal?: AbortSignal | null;
    timeoutMs?: number;
    FormDataCtor?: ImgbbFormDataConstructor;
}

interface ProviderFailureEntry {
    code: string;
    remedy: string;
}

const API_ROOT = 'https://api.imgbb.com/1/upload';
// Non-secret `storage.local` flag the worker keeps beside the key (see
// imgbb-auth.ts): true with a key saved, false with none, absent until the
// worker has recorded either. Settings reads it when the worker cannot answer.
const FLAG_KEY = 'bpbImgbbKeyed';
const KEY_LIMIT = 512;
const NAME_LIMIT = 200;
// Photos are megabytes over a consumer uplink, so this is deliberately far
// longer than a page read — long enough for a slow upload to finish, short
// enough that a dead connection still becomes a stated failure.
const DEFAULT_TIMEOUT_MS = 120000;
const RESPONSE_MAX_BYTES = 512 * 1024;
const RESPONSE_STRUCTURE_LIMITS = Object.freeze({
    maxDepth: 8,
    maxNodes: 1000,
    maxArrayItems: 100,
    maxObjectKeys: 100,
    maxStringChars: URL_LIMIT,
});

class ImgbbError extends Error {
    code: string;
    status: number | null;
    ambiguous: boolean;

    constructor(
        code: string,
        message: string,
        { status = null, ambiguous = false, cause = null }: ImgbbErrorOptions = {},
    ) {
        super(message, cause ? { cause } : undefined);
        this.name = 'ImgbbError';
        this.code = code;
        this.status = status;
        this.ambiguous = ambiguous;
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

const cleanKey = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const key = value.trim();
    return key && key.length <= KEY_LIMIT && !/\s/.test(key) ? key : null;
};

const cleanName = (value: unknown): string => String(value ?? '')
    .replace(/\.[A-Za-z0-9]{1,10}$/u, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_LIMIT);

const positiveInteger = (value: unknown): number | null => {
    const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : null;
};

const unixTime = (value: unknown): string | null => {
    const seconds = positiveInteger(value);
    if (seconds == null) return null;
    const milliseconds = seconds * 1000;
    const date = new Date(milliseconds);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

const nullableExpiration = (value: unknown): string | null => value == null || value === 0 || value === '0'
    ? null
    : unixTime(value);

const parseJson = (text: string): unknown => {
    try { return JSON.parse(text); }
    catch { return undefined; }
};

// ImgBB's own `{ success: false, error: {...} }` envelope: proof the service
// itself answered, rather than something in front of it.
const hasProviderEnvelope = (payload: unknown): boolean => {
    if (!isRecord(payload) || payload.success === true) return false;
    const error = payload.error;
    return isRecord(error)
        && Number.isInteger(error.code)
        && typeof error.message === 'string' && !!error.message.trim();
};

const providerMessage = (payload: unknown): string | null => {
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const message = error?.message;
    return typeof message === 'string' && message.trim()
        ? message.replace(/\s+/g, ' ').trim().slice(0, 300)
        : null;
};

// ImgBB states the size ceiling in its own rejection ("File too big - max 32
// MB"), and that ceiling is a property of the account, not of this extension —
// a paid plan reports a larger one. So there is no local byte limit to enforce:
// the upload is attempted and ImgBB answers. What its answers never carry is
// what the reader should do next, so each code we have actually observed adds
// one remedy sentence and maps onto the caller's own error vocabulary.
const PROVIDER_FAILURES = new Map<number, ProviderFailureEntry>([
    [100, { code: 'not-configured', remedy: 'Add a working key under Settings → Capture & reports → Report photos.' }],
    [313, { code: 'too-large', remedy: 'Use a smaller photo, or crop it before drawing the topo.' }],
    [415, { code: 'invalid-image', remedy: 'Choose a JPEG or PNG photo.' }],
]);

const providerFailure = (
    payload: unknown,
    status: number | null,
    fallbackCode: string,
    fallbackMessage: string,
): ImgbbError => {
    const rawCode = isRecord(payload) && isRecord(payload.error) ? payload.error.code : undefined;
    const code = typeof rawCode === 'number' && Number.isInteger(rawCode) ? rawCode : null;
    const known = code == null ? undefined : PROVIDER_FAILURES.get(code);
    const stated = providerMessage(payload);
    if (!stated) return new ImgbbError(fallbackCode, fallbackMessage, { status });
    // ImgBB's wording is the fact; the remedy is the advice. Keep them as two
    // sentences so the reader can see which part came from the provider.
    const message = known ? `ImgBB: ${stated.replace(/[.\s]+$/, '')}. ${known.remedy}` : stated;
    return new ImgbbError(known?.code || fallbackCode, message, { status });
};

// A 2xx whose body is not ImgBB's envelope is the most dangerous shape there
// is: ImgBB said yes, and the one thing lost is the URL of an image it is now
// hosting. It must never look like a clean refusal the caller can retry.
const UNREADABLE_SUCCESS = 'ImgBB accepted the upload but sent a reply Better Peakbagger could not read.'
    + ' Check your ImgBB account before uploading it again.';

const cleanUploadResponse = (payload: unknown, responseStatus: number | null = null): ImgbbUploadResult => {
    if (isRecord(payload) && payload.success === false && hasProviderEnvelope(payload)) {
        throw providerFailure(payload, responseStatus, 'rejected', 'ImgBB rejected the image upload.');
    }
    if (!isRecord(payload) || payload.success !== true || !isRecord(payload.data)) {
        throw new ImgbbError('invalid-response', UNREADABLE_SUCCESS, {
            status: responseStatus, ambiguous: true,
        });
    }
    const data = payload.data;
    const providerId = typeof data.id === 'string' ? data.id.trim().slice(0, 200) : '';
    const url = cleanHttpsUrl(data.url);
    const displayUrl = cleanHttpsUrl(data.display_url);
    const viewerUrl = cleanHttpsUrl(data.url_viewer);
    const thumb = isRecord(data.thumb) ? data.thumb : null;
    const medium = isRecord(data.medium) ? data.medium : null;
    const thumbnailUrl = cleanHttpsUrl(thumb?.url);
    const mediumUrl = medium?.url == null ? null : cleanHttpsUrl(medium.url);
    const deleteUrl = cleanHttpsUrl(data.delete_url);
    const width = positiveInteger(data.width);
    const height = positiveInteger(data.height);
    const bytes = positiveInteger(data.size);
    const uploadedAt = unixTime(data.time);
    const expiresAt = nullableExpiration(data.expiration);
    if (!providerId || !url || !displayUrl || !viewerUrl || !thumbnailUrl || !deleteUrl
        || width == null || height == null || bytes == null || !uploadedAt
        || (medium?.url != null && !mediumUrl)
        || (data.expiration != null && data.expiration !== 0 && data.expiration !== '0' && !expiresAt)) {
        throw new ImgbbError(
            'invalid-response',
            'ImgBB accepted the upload but returned incomplete image metadata.',
            { status: responseStatus, ambiguous: true },
        );
    }
    return {
        remote: {
            providerId,
            url,
            displayUrl,
            viewerUrl,
            thumbnailUrl,
            mediumUrl,
            uploadedAt,
            expiresAt,
        },
        deleteUrl,
        providerImage: { width, height, bytes },
    };
};

const publicError = (error: unknown, fallback = 'The ImgBB upload failed.'): ImgbbPublicError => {
    if (error instanceof ImgbbError) {
        return {
            code: error.code,
            message: error.message,
            ambiguous: error.ambiguous,
            ...(error.status == null ? {} : { status: error.status }),
        };
    }
    return { code: 'unknown', message: fallback, ambiguous: true };
};

// The statuses where ImgBB rejected the request itself, so nothing was stored
// and the message can name the key or the image. Rate limits and outages are
// classified before this is consulted.
const refusedOutright = (status: number): boolean => status === 400 || status === 401 || status === 403;

const upload = async ({
    fetch,
    key,
    blob,
    name = '',
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    FormDataCtor = globalThis.FormData,
}: ImgbbUploadOptions = {}): Promise<ImgbbUploadResult> => {
    if (typeof fetch !== 'function') throw new TypeError('ImgBB client requires fetch');
    const credential = cleanKey(key);
    if (!credential) throw new ImgbbError('not-configured', 'Enter a valid ImgBB API key.');
    if (!(blob instanceof Blob) || !/^image\//i.test(blob.type) || blob.size <= 0) {
        throw new ImgbbError('invalid-image', 'Choose a browser-decodable image to upload.');
    }
    const form = new FormDataCtor();
    form.append('image', blob, `better-peakbagger.${blob.type === 'image/png' ? 'png' : 'jpg'}`);
    const uploadName = cleanName(name);
    if (uploadName) form.append('name', uploadName);

    const endpoint = new URL(API_ROOT);
    endpoint.searchParams.set('key', credential);

    const deadline = Deadline.createRequestDeadline(timeoutMs);
    // The caller's own cancellation tears down the same request. Forwarding it
    // to the deadline's controller avoids AbortSignal.any(), which is newer
    // than the browsers this extension supports.
    const cancel = () => deadline.abort();
    if (signal) {
        if (signal.aborted) cancel();
        else signal.addEventListener('abort', cancel, { once: true });
    }
    const release = () => {
        deadline.clear();
        signal?.removeEventListener?.('abort', cancel);
    };

    let response: ImgbbResponseLike;
    try {
        response = await deadline.run(fetch(endpoint.toString(), {
            method: 'POST',
            body: form as BodyInit,
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
            signal: deadline.signal,
        }));
    } catch (cause) {
        release();
        // Both shapes are ambiguous: the image was already on the wire. They
        // differ only in what the user should do about it.
        throw deadline.expired
            ? new ImgbbError(
                'timeout',
                'ImgBB did not respond in time. Check your ImgBB account before uploading this photo again.',
                { ambiguous: true, cause },
            )
            : new ImgbbError(
                'ambiguous',
                'The connection ended before ImgBB confirmed the upload. Retrying may create a duplicate.',
                { ambiguous: true, cause },
            );
    }

    if (response?.status === 429) {
        const limit = rateLimitError('ImgBB', response);
        release();
        // A confirmed refusal must not become an ambiguous upload because its
        // error body stalled, nor be replaced by an unrelated provider code.
        throw new ImgbbError('rate-limit', limit.message, { status: 429 });
    }
    let text: string;
    try {
        text = await deadline.run(BoundedText.readBoundedResponseText(response, {
            maxBytes: RESPONSE_MAX_BYTES,
            signal: deadline.signal,
            label: 'ImgBB response',
        }));
    }
    catch (cause) {
        release();
        const tooLarge = BoundedText.isLimitError(cause);
        throw new ImgbbError(
            deadline.expired ? 'timeout' : tooLarge ? 'response-too-large' : 'ambiguous',
            (tooLarge
                ? 'ImgBB returned more response data than Better Peakbagger can safely process.'
                : 'ImgBB stopped responding before Better Peakbagger could read the result.')
                + ' Check your ImgBB account before uploading this photo again.',
            { status: response.status, ambiguous: true, cause },
        );
    }
    release();

    // Classify the status first. A service failure is answered by ImgBB's edge,
    // not by its JSON envelope, so parsing before checking turned every outage
    // page into "returned a response Better Peakbagger could not read" — a
    // parser complaint standing in for "ImgBB is down".
    const payload = parseJson(text);
    try {
        if (payload !== undefined) BoundedText.assertBoundedStructure(payload, {
            ...RESPONSE_STRUCTURE_LIMITS,
            label: 'ImgBB response structure',
        });
    } catch (cause) {
        throw new ImgbbError(
            'response-too-large',
            'ImgBB returned more response data than Better Peakbagger can safely process.'
                + ' Check your ImgBB account before uploading this photo again.',
            { status: response.status, ambiguous: true, cause },
        );
    }
    if (!response.ok) {
        // A 5xx carrying ImgBB's own error envelope is ImgBB rejecting the
        // image, so it is definite. A 5xx without one came from whatever sits
        // in front of ImgBB and says nothing about whether the backend behind
        // it stored the image, so the outcome stays unknown.
        if (response.status >= 500 && !hasProviderEnvelope(payload)) {
            throw new ImgbbError(
                'unavailable',
                `ImgBB is temporarily unavailable (HTTP ${response.status}). Try again in a few minutes.`
                    + ' Check your ImgBB account before uploading this photo again.',
                { status: response.status, ambiguous: true },
            );
        }
        const refused = refusedOutright(response.status);
        throw providerFailure(
            payload,
            response.status,
            refused ? 'rejected' : 'provider',
            refused
                ? 'ImgBB rejected the API key or image.'
                : 'ImgBB could not accept the image. Try again later.',
        );
    }
    return cleanUploadResponse(payload, response.status);
};

export const imgbbClient = {
    API_ROOT,
    FLAG_KEY,
    RESPONSE_MAX_BYTES,
    RESPONSE_STRUCTURE_LIMITS,
    ImgbbError,
    cleanKey,
    cleanUploadResponse,
    publicError,
    upload,
};
