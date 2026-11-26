// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — device-local Open-Meteo API-key storage.
//
// Like the ImgBB key, the credential is device-local extension storage, never
// `storage.sync` or a GitHub backup; it moves between browsers only through
// the manual settings file's explicit credentials option. Three records share
// `storage.local`:
//
// - `bpbOpenMeteoAuth` holds the key. Only the worker reads it.
// - `bpbOpenMeteoKeyed` is a non-secret flag written in the same `set()` as the
//   key, so Peakbagger content scripts can decide whether to route through the
//   worker without ever reading the credential.
// - `bpbOpenMeteoIssue` records the last time Open-Meteo declined a keyed
//   request and which API it was for, tied to the key's `savedAt` so a
//   replaced key starts clean. A later accepted request to that API clears it.

import { cleanOpenMeteoKey, isOpenMeteoRoute, OPEN_METEO_FLAG_KEY, type OpenMeteoRoute } from './open-meteo-key.ts';
import { storageValue as StorageValue } from '../storage/storage-value.ts';

export interface OpenMeteoStorageArea {
    get(keys: string | string[]): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
}

export interface OpenMeteoAuthRecord {
    key: string;
    savedAt: string | null;
}

export interface OpenMeteoIssue {
    at: string;
    status: number;
    reason: string | null;
    route: OpenMeteoRoute;
    keySavedAt: string | null;
}

export interface OpenMeteoIssueInput {
    status: number;
    reason: string | null;
    route: OpenMeteoRoute;
    at: string;
}

export interface OpenMeteoReplaceResult {
    replaced: boolean;
    current: OpenMeteoAuthRecord | null;
}

export interface OpenMeteoKeyStore {
    read(): Promise<OpenMeteoAuthRecord | null>;
    getKey(): Promise<string | null>;
    setKey(key: unknown, savedAt?: string): Promise<{ configured: true; savedAt: string }>;
    clear(): Promise<OpenMeteoAuthRecord | null>;
    replace(value: unknown): Promise<OpenMeteoAuthRecord | null>;
    replaceIfCurrent(expected: unknown, replacement: unknown): Promise<OpenMeteoReplaceResult>;
    readIssue(): Promise<OpenMeteoIssue | null>;
    recordIssue(issue: OpenMeteoIssueInput, key: string): Promise<boolean>;
    clearIssue(route: OpenMeteoRoute, key: string): Promise<boolean>;
}

const STORAGE_KEY = 'bpbOpenMeteoAuth';
const FLAG_KEY = OPEN_METEO_FLAG_KEY;
const ISSUE_KEY = 'bpbOpenMeteoIssue';

interface StorageHost { storage?: { local?: OpenMeteoStorageArea } }

const resolveLocalArea = (): OpenMeteoStorageArea | null => {
    const scope = globalThis as typeof globalThis & { browser?: StorageHost; chrome?: StorageHost };
    const api = scope.browser?.storage ? scope.browser : scope.chrome?.storage ? scope.chrome : null;
    return api?.storage?.local || null;
};

const readRecord = (value: unknown): OpenMeteoAuthRecord | null => {
    const record = value && typeof value === 'object' ? value as { key?: unknown; savedAt?: unknown } : null;
    const key = cleanOpenMeteoKey(record?.key);
    return key ? { key, savedAt: typeof record?.savedAt === 'string' ? record.savedAt : null } : null;
};

const cleanRecord = (value: unknown): OpenMeteoAuthRecord | null => {
    if (value == null) return null;
    const record = readRecord(value);
    if (!record) throw new TypeError('Open-Meteo key is invalid.');
    return record;
};

const readIssueValue = (value: unknown): OpenMeteoIssue | null => {
    const issue = value && typeof value === 'object' ? value as Record<string, unknown> : null;
    if (!issue || typeof issue.at !== 'string' || !Number.isInteger(issue.status) || !isOpenMeteoRoute(issue.route)) return null;
    return {
        at: issue.at,
        status: issue.status as number,
        reason: typeof issue.reason === 'string' ? issue.reason.slice(0, 200) : null,
        route: issue.route,
        keySavedAt: typeof issue.keySavedAt === 'string' ? issue.keySavedAt : null,
    };
};

const createKeyStore = (area: OpenMeteoStorageArea | null = resolveLocalArea()): OpenMeteoKeyStore => {
    let mutationQueue: Promise<unknown> = Promise.resolve();
    const requireArea = () => {
        if (!area) throw new Error('Open-Meteo credential storage is unavailable.');
        return area;
    };
    const read = async (): Promise<OpenMeteoAuthRecord | null> => {
        const result = await requireArea().get(STORAGE_KEY);
        return readRecord(result?.[STORAGE_KEY]);
    };
    const mutate = <T>(operation: () => Promise<T>): Promise<T> => {
        const pending = mutationQueue.then(operation);
        mutationQueue = pending.catch(() => {});
        return pending;
    };
    // The flag and key change in one storage call. An issue belongs to the key
    // saved at its `keySavedAt`: a replacement clears it, while restoring that
    // same record (an import rollback) keeps it.
    const write = async (next: OpenMeteoAuthRecord | null) => {
        const storage = requireArea();
        if (next == null) {
            await storage.remove([STORAGE_KEY, FLAG_KEY, ISSUE_KEY]);
            return;
        }
        await storage.set({ [STORAGE_KEY]: next, [FLAG_KEY]: true });
        const issue = readIssueValue((await storage.get(ISSUE_KEY))?.[ISSUE_KEY]);
        if (issue && issue.keySavedAt !== next.savedAt) await storage.remove(ISSUE_KEY);
    };
    const replace = (value: unknown): Promise<OpenMeteoAuthRecord | null> => {
        const next = cleanRecord(value);
        return mutate(async () => { await write(next); return next; });
    };
    const replaceIfCurrent = (expected: unknown, replacement: unknown): Promise<OpenMeteoReplaceResult> => {
        const expectedRecord = cleanRecord(expected);
        const next = cleanRecord(replacement);
        return mutate(async () => {
            const current = await read();
            if (!StorageValue.same(current, expectedRecord)) return { replaced: false, current };
            await write(next);
            return { replaced: true, current: next };
        });
    };
    const readIssue = async (): Promise<OpenMeteoIssue | null> => {
        const result = await requireArea().get([STORAGE_KEY, ISSUE_KEY]);
        const issue = readIssueValue(result?.[ISSUE_KEY]);
        const record = readRecord(result?.[STORAGE_KEY]);
        return issue && record && issue.keySavedAt === record.savedAt ? issue : null;
    };
    // Recorded only while the key that was declined is still the saved key, so
    // a request in flight across Save or Remove cannot stain the new state.
    const recordIssue = (issue: OpenMeteoIssueInput, key: string) => mutate(async () => {
        const current = await read();
        if (!current || current.key !== key || !isOpenMeteoRoute(issue.route)) return false;
        await requireArea().set({ [ISSUE_KEY]: {
            at: issue.at, status: issue.status, reason: issue.reason, route: issue.route, keySavedAt: current.savedAt,
        } });
        return true;
    });
    // An accepted request to the declined API means the note no longer
    // describes this key (a transient refusal, or a plan upgraded since).
    const clearIssue = (route: OpenMeteoRoute, key: string) => mutate(async () => {
        const result = await requireArea().get([STORAGE_KEY, ISSUE_KEY]);
        const issue = readIssueValue(result?.[ISSUE_KEY]);
        if (!issue || issue.route !== route || readRecord(result?.[STORAGE_KEY])?.key !== key) return false;
        await requireArea().remove(ISSUE_KEY);
        return true;
    });
    return {
        read,
        getKey: async () => (await read())?.key || null,
        setKey: async (key: unknown, savedAt = new Date().toISOString()) => {
            const cleaned = cleanOpenMeteoKey(key);
            if (!cleaned) throw new TypeError('Open-Meteo key is invalid.');
            await replace({ key: cleaned, savedAt });
            return { configured: true as const, savedAt };
        },
        clear: () => replace(null),
        replace,
        replaceIfCurrent,
        readIssue,
        recordIssue,
        clearIssue,
    };
};

const keyStore = createKeyStore();

export const openMeteoAuth = {
    STORAGE_KEY,
    FLAG_KEY,
    ISSUE_KEY,
    createKeyStore,
    keyStore,
};
