// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { favoriteClimbers as Favorites, type FavoriteClimberEntry } from '../favorites/favorite-climbers.ts';
import * as Ignored from '../favorites/ignored-climbers.ts';
import { BUDDY_INTENTS_KEY } from '../favorites/buddy-state.ts';
import {
    climberSyncControlState, createClimberListSync, ignoredListAdapter, readClimberListSyncState, readIgnoredSyncState,
    type CreateClimberListSyncOptions, type IgnoredSyncActionMessage, type IgnoredSyncResponse, type IgnoredSyncStore,
} from './climber-list-sync.ts';
import { favoritesListAdapter } from './favorites-sync-adapter.ts';

const legacyBackupState = 'bpbFavoritesBackupState';
const legacyAlarm = 'bpb-favorites-backup';
type ListName = 'favorites' | 'ignored';
type Response = IgnoredSyncResponse<FavoriteClimberEntry | Ignored.IgnoredClimberEntry>;
type ClimberListsOptions = Omit<CreateClimberListSyncOptions, 'store' | 'adapter' | 'adoptBaseline'> & {
    ignoredStore: IgnoredSyncStore;
    favoritesStore: IgnoredSyncStore<FavoriteClimberEntry>;
    legacyEnabled(): Promise<boolean>;
};
const storageFailure = () => ({ ok: false as const, error: {
    code: 'storage', message: 'Climber list sync settings could not be read or saved. Try again.',
} });

export function createClimberLists({ ignoredStore, favoritesStore, legacyEnabled, ...options }: ClimberListsOptions) {
    const { storage, alarms } = options;
    const favoriteKey = favoritesListAdapter.stateKey;
    const engines = {
        ignored: createClimberListSync({ ...options, store: ignoredStore, adapter: ignoredListAdapter }),
        favorites: createClimberListSync({
            ...options, store: favoritesStore, adapter: favoritesListAdapter,
            adoptBaseline: async (scope, entries) => {
                const saved = (await storage.get(legacyBackupState))[legacyBackupState];
                if (!saved || typeof saved !== 'object') return false;
                const baseline = saved as { scope?: unknown; signature?: unknown };
                return baseline.scope === scope && baseline.signature === Favorites.backupSignature({
                    schemaVersion: Favorites.SCHEMA_VERSION, entries,
                });
            },
        }),
    };
    const readFavoriteState = (value: unknown) =>
        readClimberListSyncState(value, favoritesListAdapter.validateEntries);
    // Initialize under the same local storage lane as mutations and consent
    // changes. Once recorded, settings imports and browser sync cannot opt in.
    let initialized: Promise<void> | null = null;
    const migrate = () => initialized ??= favoritesStore.run(async () => {
        const values = await storage.get(favoriteKey);
        if (values[favoriteKey] !== undefined) return;
        const enabled = await legacyEnabled();
        await storage.set({ [favoriteKey]: { ...readFavoriteState(undefined)!, enabled, phase: enabled ? 'pending' : 'local' } });
    }).catch(error => { initialized = null; throw error; });

    const otherList = (list: ListName): ListName => list === 'ignored' ? 'favorites' : 'ignored';
    const run = async (list: ListName, operation: () => Promise<Response>, retryMove = false): Promise<Response> => {
        try {
            if (list === 'favorites') await migrate();
            const result = await operation();
            if (!retryMove || result.ok || result.error.code !== 'list-conflict') return result;
            // A remote move has two halves. Let the removal land on the
            // opposite list before retrying the blocked addition. Each engine
            // rechecks consent, pending reviews and cooldown at execution time.
            if (list === 'ignored') await migrate();
            await engines[otherList(list)].automatic();
            return await engines[list].retryListConflict();
        } catch { return storageFailure(); }
    };

    // The shared control has one durable write. A failed opt-in cannot leave
    // only one list syncing. Cancellation starts before any async storage I/O.
    let controlGeneration = 0;
    const sharedControl = async (action: 'status' | 'enable' | 'disable') => {
        const token = action === 'status' ? controlGeneration : ++controlGeneration;
        if (action === 'disable') {
            engines.favorites.cancel();
            engines.ignored.cancel();
        }
        try {
            // An explicit choice supersedes migration, even if the legacy
            // settings record is unreadable while the user is opting out.
            // If migration fails, still let the user turn off the other list.
            if (action === 'status') await migrate().catch(() => {});
            return await favoritesStore.run(async () => {
                const values = await storage.get([favoriteKey, Ignored.SYNC_KEY]);
                const favorites = action === 'status' && values[favoriteKey] === undefined
                    ? null : readFavoriteState(values[favoriteKey]);
                const ignored = readIgnoredSyncState(values[Ignored.SYNC_KEY]);
                const unavailable = !favorites && !ignored ? 'both' : !favorites ? 'favorites' : !ignored ? 'ignored' : null;
                const result = { ok: true as const, ...(unavailable ? { unavailable } : {}) };
                if (action === 'status') return { ...result, favorites: !!favorites?.enabled, ignored: !!ignored?.enabled };
                const enabled = action === 'enable';
                if (enabled) {
                    if (unavailable) return storageFailure();
                    const access = await options.getAccess({});
                    if (access.error) return { ok: false, error: access.error };
                }
                if (token !== controlGeneration) return { ok: false, error: { code: 'cancelled', message: 'The sync setting changed.' } };
                // Never replace a newer or damaged journal with a blank one.
                if (favorites || ignored) await storage.set({
                    ...(favorites && { [favoriteKey]: climberSyncControlState(favorites, enabled) }),
                    ...(ignored && { [Ignored.SYNC_KEY]: climberSyncControlState(ignored, enabled) }),
                });
                // The persisted state is authoritative. A stale alarm rechecks
                // consent, and startup restores any missing periodic alarm.
                await Promise.allSettled([engines.favorites.refreshControlAlarms(enabled), engines.ignored.refreshControlAlarms(enabled)]);
                return { ...result, favorites: enabled, ignored: enabled };
            });
        } catch { return storageFailure(); }
    };
    const listAction = (list: ListName, message: IgnoredSyncActionMessage, requireEnabled = true) => {
        const engine = engines[list];
        const retryMove = message.action === 'sync' || message.action === 'check';
        return run(list, () => message.action === 'status'
            ? engine.status() : engine.action(message, { softListConflict: retryMove, requireEnabled }), retryMove);
    };
    const invalid = () => ({ ok: false, error: { code: 'invalid', message: 'Invalid climber list action.' } });
    const action = (message: IgnoredSyncActionMessage) => {
        if (message.list === undefined) {
            return message.action === 'status' || message.action === 'enable' || message.action === 'disable'
                ? sharedControl(message.action) : invalid();
        }
        if (message.list !== 'ignored' && message.list !== 'favorites') return invalid();
        const acceptsRestore = message.list === 'favorites' && message.action === 'accept-restore';
        if (!acceptsRestore && !['status', 'sync', 'backup', 'restore', 'confirm', 'dismiss', 'check'].includes(String(message.action))) return invalid();
        return listAction(message.list, message);
    };
    const start = async ({ startup = false } = {}) => {
        // The retired alarm has no handler. Failure to clear it must not
        // hold up recovery of an interrupted sync.
        await Promise.resolve(alarms?.clear?.(legacyAlarm)).catch(() => {});
        await Promise.all((['ignored', 'favorites'] as const).map(list =>
            run(list, () => engines[list].start({ startup, softListConflict: true }), true)));
    };
    const onAlarm = (name: string) => {
        for (const [list, adapter] of [['favorites', favoritesListAdapter], ['ignored', ignoredListAdapter]] as const) {
            if (name === adapter.alarms.periodic || name === adapter.alarms.changes) {
                return run(list, () => engines[list].automatic({ softListConflict: true }), true);
            }
        }
        return undefined;
    };
    const onChanged = (changes: Record<string, unknown>, connectionChanged: boolean) => {
        if (connectionChanged) {
            engines.favorites.cancel();
            void migrate().then(() => engines.favorites.connectionChanged()).catch(() => {});
            void engines.ignored.connectionChanged();
        }
        const favoritesChanged = Boolean(changes[Favorites.FAVORITES_KEY]);
        const ignoredChanged = Boolean(changes[Ignored.IGNORED_KEY]);
        if (favoritesChanged || ignoredChanged) {
            void migrate().then(() => engines.favorites.localChanged({ otherList: !favoritesChanged })).catch(() => {});
        }
        if (favoritesChanged || ignoredChanged || changes[Favorites.BUDDY_CACHE_KEY] || changes[BUDDY_INTENTS_KEY]) {
            void engines.ignored.localChanged({ otherList: !ignoredChanged }).catch(() => {});
        }
    };
    return { action, legacyIgnoredAction: (message: IgnoredSyncActionMessage) => listAction('ignored', message, false),
        start, onAlarm, onChanged };
}
