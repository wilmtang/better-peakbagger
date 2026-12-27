// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — shared settings storage.
// Loaded into every isolated-world content script (theme, bridge, filter), the
// options page, and the background worker, where extension storage is
// available. It is NOT usable from the page MAIN world (the GPX analyzer),
// which reaches settings through the bridge (src/settings/bridge.js) instead.
//
// The schema itself — defaults, bounds, and validators — lives in the pure
// src/settings/settings-schema.js. ES-module imports carry it into this module and into
// the MAIN-world bundles that validate settings without storage access. This
// file adds only chrome.storage access on top of it.

import { settingsSchema as Schema } from './settings-schema.ts';
import { cleanExperimentalChoices, legacyExperimentalChoices } from './experimental-features.ts';
import { themeResolve as ThemeResolve, type ResolvedTheme } from '../theme/theme-resolve.ts';
import { storageValue as StorageValue } from '../storage/storage-value.ts';

export const STORAGE_KEY = 'bpbSettings';
export const DEVICE_STORAGE_KEY = 'bpbDeviceSettings';
const MAP_CHOICE_TIME = 'bpbMapChoiceAt';
const { DEFAULTS, clean } = Schema;

export type SettingsData = typeof DEFAULTS;

export interface SettingsStorageArea {
    get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
}

export interface SettingsStorageChange {
    newValue?: unknown;
    oldValue?: unknown;
}

export type SettingsStorageListener = (
    changes: Record<string, SettingsStorageChange>,
    areaName?: string,
) => void;

export interface SettingsStorageOnChanged {
    addListener(listener: SettingsStorageListener): void;
    removeListener(listener: SettingsStorageListener): void;
}

export interface CreateSettingsStoreOptions {
    area?: SettingsStorageArea | null;
    localArea?: SettingsStorageArea | null;
    onChanged?: SettingsStorageOnChanged | null;
    sendMessage?: ((message: unknown) => unknown) | null;
}

type ExtensionApiLike = {
    storage?: {
        sync?: SettingsStorageArea;
        local?: SettingsStorageArea;
        session?: SettingsStorageArea;
        onChanged?: SettingsStorageOnChanged;
    };
    runtime?: {
        sendMessage?: (message: unknown) => unknown;
    };
};

type DeviceSettingsRecord = {
    schemaVersion?: unknown;
    settings?: unknown;
    legacyChoicesPending?: unknown;
};

type SettingsSnapshot = {
    current: SettingsData;
    raw: Record<string, unknown>;
    installed: unknown;
};

type SettingsPatchResponse = {
    ok?: boolean;
    settings?: unknown;
    error?: { message?: string };
};

const resolveApi = (): ExtensionApiLike | null => {
    const browserApi = (globalThis as { browser?: ExtensionApiLike }).browser;
    if (browserApi?.storage) return browserApi;
    if (typeof chrome !== 'undefined' && chrome.storage) return chrome as unknown as ExtensionApiLike;
    return null;
};

const unavailable = () => new Error('Settings storage is unavailable.');

const installedDeviceSettings = (value: unknown): Record<string, unknown> | null => {
    if (value === undefined) return null;
    const installed = value as DeviceSettingsRecord | null;
    if (installed?.schemaVersion !== 1 || !installed.settings || typeof installed.settings !== 'object'
        || Array.isArray(installed.settings)) throw unavailable();
    return installed.settings as Record<string, unknown>;
};

// Until this account's synced settings have been seen, an old Summit Cloud Cover
// opt-out in them can still arrive, even if another feature was switched here.
const legacyChoicesPending = (value: unknown): boolean => {
    const device = installedDeviceSettings(value);
    return !device || !Object.hasOwn(device, 'experimentalFeatures')
        || (value as DeviceSettingsRecord).legacyChoicesPending === true;
};

const hasLegacyGithubConnection = (local: Record<string, unknown>): boolean => {
    const auth = local.bpbGithubAuth as { token?: unknown; repo?: unknown } | undefined;
    return Boolean(auth?.token && auth.repo);
};

// The accessor is injectable so storage-failure and concurrency behavior can
// be exercised without a browser. get() remains fail-soft: passive rendering
// and feature gates whose defaults disable the action must survive a temporary
// sync-storage failure. Privacy gates and preservation actions use
// requireCurrent(), because defaults must never authorize capture or become a
// valid-looking backup. Mutations stay strict for the same preservation reason.
export const createSettingsStore = ({
    area = resolveApi()?.storage?.sync || null,
    localArea = resolveApi()?.storage?.local || null,
    onChanged = resolveApi()?.storage?.onChanged || null,
    sendMessage = resolveApi()?.runtime?.sendMessage
        ? (message: unknown) => {
            const send = resolveApi()?.runtime?.sendMessage;
            if (typeof send !== 'function') {
                throw new Error('The settings worker route is unavailable.');
            }
            return send(message);
        }
        : null,
}: CreateSettingsStoreOptions = {}) => {
    let mutationQueue: Promise<unknown> = Promise.resolve();
    let firstRead: SettingsData | undefined;
    // Only the worker uses session storage. A hidden tab can finish painting
    // after the worker which accepted a newer choice has gone to sleep.
    let latestMapChoice = 0;
    const recordMapChoice = async (time: number) => {
        latestMapChoice = Math.max(latestMapChoice, time);
        // The preference has already committed. A session failure must not
        // report a failed save or undo opt-out.
        try { await resolveApi()?.storage?.session?.set({ [MAP_CHOICE_TIME]: latestMapChoice }); }
        catch (error) { console.warn('Better Peakbagger: could not retain map choice order across worker restarts', error); }
    };

    const readSnapshot = async (
        syncedOverride?: Record<string, unknown>,
        migratePersonal = false,
    ): Promise<SettingsSnapshot> => {
        if (!area || !localArea) throw unavailable();
        const [synced, local] = await Promise.all([
            syncedOverride || area.get(STORAGE_KEY),
            localArea.get([DEVICE_STORAGE_KEY, 'bpbGithubAuth', ...(migratePersonal ? Schema.PERSONAL_KEYS : [])]),
        ]);
        const raw = (synced?.[STORAGE_KEY] as Record<string, unknown> | undefined) || {};
        const installed = local[DEVICE_STORAGE_KEY];
        const device = installedDeviceSettings(installed);
        // An existing local connection preserves the old installation's choices.
        // Another device may already have removed the legacy keys. A connection
        // alone never establishes consent for a missing transfer preference.
        const connected = hasLegacyGithubConnection(local);
        const merged: Record<string, unknown> = { ...raw };
        const defaultsRecord = DEFAULTS as Record<string, unknown>;
        for (const key of Schema.DEVICE_KEYS) {
            // There was never a synced Maptoolkit opt-in to migrate.
            const legacy = key !== 'rememberedAscentMaptoolkit' && key !== 'peakMapLayerFallback'
                && (connected || !Schema.TRANSFER_KEYS.includes(key));
            merged[key] = device ? device[key] : legacy ? raw[key] ?? defaultsRecord[key] : defaultsRecord[key];
        }
        // None of these keys is ever trusted from sync. An installation from before the
        // experimental list still honors its old synced Summit Cloud Cover opt-out.
        merged.developmentInstall = device?.developmentInstall;
        merged.slopeSource = device?.slopeSource;
        merged.experimentalFeatures = {
            ...(legacyChoicesPending(installed) ? legacyExperimentalChoices(raw) : {}),
            ...cleanExperimentalChoices(device?.experimentalFeatures),
        };
        for (const key of Schema.PERSONAL_KEYS) {
            if (!Object.hasOwn(raw, key) && local?.[key] !== undefined) merged[key] = local[key];
        }
        return { current: clean(merged), raw, installed };
    };
    const read = async ({ includeLegacy = false }: { includeLegacy?: boolean } = {}): Promise<SettingsData> => {
        const { current } = await readSnapshot(undefined, includeLegacy);
        firstRead ??= current;
        return current;
    };
    // A local consent record is authoritative even without a connection. Only
    // connected installations that predate device settings need the legacy
    // sync-storage migration performed by read().
    const legacyFavoritesBackupEnabled = async (): Promise<boolean> => {
        if (!localArea) throw unavailable();
        const local = await localArea.get([DEVICE_STORAGE_KEY, 'bpbGithubAuth']);
        const device = installedDeviceSettings(local[DEVICE_STORAGE_KEY]);
        if (device) return clean(device).autoFavoritesBackup;
        return hasLegacyGithubConnection(local) && (await read()).autoFavoritesBackup;
    };
    const write = async (
        next: SettingsData,
        snapshot: SettingsSnapshot,
        mode: 'device' | 'migration' | 'full' = 'full',
    ): Promise<SettingsData> => {
        if (!area || !localArea) throw unavailable();
        const nextRecord = next as Record<string, unknown>;
        // A settled record stays settled, even when this write could not read sync.
        const undecided = mode !== 'full' && legacyChoicesPending(snapshot.installed) && !Object.keys(snapshot.raw).length
            && !Object.hasOwn(next.experimentalFeatures, 'summitCloud');
        const device = { schemaVersion: 1, ...(undecided && { legacyChoicesPending: true }),
            settings: Object.fromEntries(Schema.DEVICE_KEYS.map(key => [key, nextRecord[key]])) };
        // Installation must not publish a new default-filled sync item before
        // the browser has downloaded this account's existing preferences.
        const synced = mode === 'device' ? snapshot.raw : Object.fromEntries(Object.entries(nextRecord).filter(([key, value]) => !Schema.DEVICE_KEYS.includes(key)
            && (mode !== 'migration' || Object.hasOwn(snapshot.raw, key) || (Schema.PERSONAL_KEYS.includes(key) && value != null))));
        const deviceChanged = !StorageValue.same(device, snapshot.installed);
        if (deviceChanged) await localArea.set({ [DEVICE_STORAGE_KEY]: device });
        try {
            if (!StorageValue.same(synced, snapshot.raw)) await area.set({ [STORAGE_KEY]: synced });
        } catch (error) {
            // The worker queue owns local settings, so no newer local patch can
            // be lost while reverting a failed two-area write.
            if (deviceChanged) {
                if (snapshot.installed === undefined) await localArea.remove(DEVICE_STORAGE_KEY);
                else await localArea.set({ [DEVICE_STORAGE_KEY]: snapshot.installed });
            }
            throw error;
        }
        return next;
    };

    // Legacy UI preferences are read separately: a slow preference read must
    // never delay an authoritative feature/privacy gate.
    const preferences = async (keys: string | string[]): Promise<SettingsData> => {
        if (!area) throw unavailable();
        const requested = Array.isArray(keys) ? keys : [keys];
        if (requested.some(key => !Schema.PERSONAL_KEYS.includes(key))) throw unavailable();
        const synced = await area.get(STORAGE_KEY);
        const raw = (synced?.[STORAGE_KEY] as Record<string, unknown> | undefined) || {};
        const missing = requested.filter(key => !Object.hasOwn(raw, key));
        if (missing.length && !localArea) throw unavailable();
        const legacy = missing.length && localArea
            ? await localArea.get(Array.isArray(keys) ? missing : missing[0])
            : {};
        const merged = { ...legacy, ...raw };
        return clean(merged);
    };

    const get = async (): Promise<SettingsData> => {
        try {
            return await read();
        } catch {
            return { ...DEFAULTS };
        }
    };

    // Queue the actual off edge. Reading the current sync flag here can miss
    // a quick off/on pair. Never publish another device's settings back to sync.
    const forgetSyncedMapChoice = () => {
        const disabledAt = Date.now();
        const operation = mutationQueue.then(async () => {
            // Sync is optional here: it only carries a pre-upgrade experimental opt-out.
            const snapshot = await readSnapshot().catch(() => readSnapshot({}));
            const device = installedDeviceSettings(snapshot.installed);
            if (device?.rememberedAscentMaptoolkit || device?.peakMapLayerFallback) {
                await write({ ...snapshot.current, rememberedAscentMaptoolkit: false, peakMapLayerFallback: '' }, snapshot, 'device');
            }
            await recordMapChoice(disabledAt);
        });
        mutationQueue = operation.catch(() => {});
        return operation;
    };

    // Background-owned read-modify-write operation. The worker calls this for
    // SETTINGS_PATCH messages, serializing patches from every extension
    // context in one queue. Keeping this public also gives non-browser tests a
    // strict mutation path without pretending a worker exists.
    const applyPatch = (
        patch: unknown,
        { onlyIfUnset = false, migration = false, mapChoiceAt }: { onlyIfUnset?: boolean; migration?: boolean; mapChoiceAt?: number } = {},
    ): Promise<SettingsData> => {
        const receivedAt = Date.now();
        const chosenAt = typeof mapChoiceAt === 'number' && Number.isFinite(mapChoiceAt) ? Math.min(mapChoiceAt, receivedAt) : receivedAt;
        const operation = mutationQueue.then(async () => {
            const snapshot = await readSnapshot(undefined, true);
            const { current } = snapshot;
            const currentRecord = current as Record<string, unknown>;
            const proposed = patch && typeof patch === 'object' && !Array.isArray(patch)
                ? (patch as Record<string, unknown>)
                : {};
            const updates = Object.fromEntries(Object.entries(proposed).filter(([key]) => !onlyIfUnset || currentRecord[key] == null));
            if (onlyIfUnset && !Object.keys(updates).length) return current;
            // A picker write may arrive after the user turned memory off.
            // Resolve it against the worker queue, including same-layer picks.
            const pickerWrite = !Object.hasOwn(updates, 'rememberMapLayer') && ('mapLastLayer' in updates || 'rememberedAscentMaptoolkit' in updates);
            if (pickerWrite) {
                if (!latestMapChoice && current.rememberMapLayer) {
                    try {
                        const stored = (await resolveApi()?.storage?.session?.get(MAP_CHOICE_TIME))?.[MAP_CHOICE_TIME];
                        if (typeof stored === 'number' && Number.isFinite(stored)) latestMapChoice = stored;
                    } catch (error) {
                        // Without ordering evidence, only allow a switch away from the provider.
                        if (!('mapLastLayer' in updates)) throw error;
                    }
                }
                if (!current.rememberMapLayer || chosenAt < latestMapChoice) {
                    delete updates.mapLastLayer;
                    delete updates.rememberedAscentMaptoolkit;
                    if (!Object.keys(updates).length) return current;
                }
                if ('mapLastLayer' in updates) {
                    // Preserve the last compatible choice across any number
                    // of native-only selections, including regional maps.
                    updates.peakMapLayerFallback = Schema.peakMapRaster(updates.mapLastLayer) ? '' : Schema.peakMapLayer(current);
                    updates.rememberedAscentMaptoolkit = false;
                } else if (updates.rememberedAscentMaptoolkit === true) {
                    updates.peakMapLayerFallback = '';
                }
            }
            // One switch sends one feature. A second quick switch must not restore the first.
            if ('experimentalFeatures' in updates) {
                updates.experimentalFeatures = { ...current.experimentalFeatures, ...cleanExperimentalChoices(updates.experimentalFeatures) };
            }
            const next = clean({ ...currentRecord, ...updates });
            // Local edits can race the initial download just like installation.
            const deviceOnly = Object.keys(updates).every(key => Schema.DEVICE_KEYS.includes(key));
            await write(next, snapshot, migration ? 'migration' : deviceOnly ? 'device' : 'full');
            if ((pickerWrite && current.rememberMapLayer) || current.rememberMapLayer !== next.rememberMapLayer) {
                await recordMapChoice(chosenAt);
            }
            return next;
        });
        mutationQueue = operation.catch(() => {});
        return operation;
    };

    // Compare and replace inside the same queue as ordinary SETTINGS_PATCH
    // writes. Manual file import uses this to restore its snapshot only while
    // no newer settings mutation has won.
    const replaceIfCurrent = (
        expected: unknown,
        replacement: unknown,
    ): Promise<{ replaced: boolean; current: SettingsData }> => {
        const operation = mutationQueue.then(async () => {
            const snapshot = await readSnapshot(undefined, true);
            const { current } = snapshot;
            if (!StorageValue.same(current, clean(expected))) {
                return { replaced: false, current };
            }
            const next = clean(replacement);
            await write(next, snapshot);
            return { replaced: true, current: next };
        });
        mutationQueue = operation.catch(() => {});
        return operation;
    };

    const set = async (
        patch: Partial<SettingsData> | Record<string, unknown>,
        { onlyIfUnset = false, mapChoiceAt }: { onlyIfUnset?: boolean; mapChoiceAt?: number } = {},
    ): Promise<SettingsData> => {
        if (typeof sendMessage !== 'function') {
            throw new Error('The settings worker route is unavailable.');
        }
        const response = await sendMessage({
            type: 'SETTINGS_PATCH',
            patch,
            ...(onlyIfUnset ? { onlyIfUnset: true } : {}),
            ...(mapChoiceAt !== undefined ? { mapChoiceAt } : {}),
        }) as SettingsPatchResponse | undefined;
        if (response?.ok && response.settings) return clean(response.settings);
        const message = response?.error?.message || 'The setting could not be saved.';
        throw new Error(message);
    };

    // Fires cb(settings) whenever the stored settings change (e.g. from the
    // options page or another tab). Returns an unsubscribe function. `onUnreadable`
    // is for an owner that also reads on its own and must never keep an old answer:
    // it hears failed reads, and every change, since a value equal to the last one
    // published here can still be news after a read this subscription did not see.
    const subscribe = (cb: (settings: SettingsData) => void, onUnreadable?: () => void): (() => void) => {
        if (!onChanged) return () => {};
        let generation = 0;
        let published: SettingsData | undefined;
        const handler: SettingsStorageListener = (changes, areaName) => {
            if (((areaName === 'sync' || areaName === undefined) && changes[STORAGE_KEY])
                || (areaName === 'local' && changes[DEVICE_STORAGE_KEY])) {
                const revision = ++generation;
                const synced = areaName !== 'local' ? { [STORAGE_KEY]: changes[STORAGE_KEY].newValue } : undefined;
                return readSnapshot(synced).then(({ current }) => {
                    if (revision !== generation) return;
                    // Moving unchanged defaults to the local record is not a
                    // newer user choice. In particular, it must not suppress
                    // the error/rollback of a simultaneous portable write.
                    const previous = published ?? firstRead;
                    published = current;
                    if (onUnreadable || areaName !== 'local' || !StorageValue.same(current, previous)) cb(current);
                }, () => { if (revision === generation) onUnreadable?.(); });
            }
        };
        onChanged.addListener(handler);
        return () => {
            generation++; // Discard any snapshot still awaiting the other storage area.
            onChanged.removeListener(handler);
        };
    };

    return {
        STORAGE_KEY, DEVICE_STORAGE_KEY,
        migrate: (installation: { developmentInstall?: boolean } = {}) => applyPatch(installation, { migration: true }),
        DEFAULTS,
        clean,
        get,
        requireCurrent: read, legacyFavoritesBackupEnabled, preferences,
        set,
        applyPatch,
        forgetSyncedMapChoice,
        replaceIfCurrent,
        subscribe,
        resolveTheme: (preference: unknown): ResolvedTheme => ThemeResolve.resolve(preference),
    };
};

export type SettingsStore = ReturnType<typeof createSettingsStore>;

export const settings = createSettingsStore();
