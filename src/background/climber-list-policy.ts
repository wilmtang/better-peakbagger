// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { favoriteClimbers as F, FAVORITES_SYNC_KEY } from '../favorites/favorite-climbers.ts';
import * as I from '../favorites/ignored-climbers.ts';
import { BUDDY_INTENTS_KEY, readBuddyIntents } from '../favorites/buddy-state.ts';

export interface ClimberListStorage {
    get(keys: string | string[]): Promise<Record<string, unknown>>;
    set?(items: Record<string, unknown>): Promise<void>;
}

export type ClimberListLane = <T>(operation: () => Promise<T> | T) => Promise<T>;

export interface ClimberListMember {
    cid: number;
    name: string;
}

export interface ClimberListPolicyError extends Error {
    code: 'storage' | 'list-conflict';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

// Both lists, including sync reconciliation, share one short storage lane.
// A check in a separate queue could let concurrent favorite/ignore adds win.
const lanes = new WeakMap<ClimberListStorage, ClimberListLane>();
export const climberListLane = (storage: ClimberListStorage): ClimberListLane => {
    const existing = lanes.get(storage);
    if (existing) return existing;
    let tail: Promise<unknown> = Promise.resolve();
    const lane: ClimberListLane = operation => {
        const pending = tail.then(operation, operation);
        tail = pending.catch(() => {});
        return pending;
    };
    lanes.set(storage, lane);
    return lane;
};
function unavailable(): never {
    const error: ClimberListPolicyError = Object.assign(
        new Error('Climber lists are unavailable. Try again.'),
        { code: 'storage' as const },
    );
    throw error;
}
function conflict(entries: readonly ClimberListMember[], message: string): never {
    const first = entries[0]!;
    const who = entries.length === 1
        ? first.name
        : `${first.name} and ${entries.length - 1} other climber${entries.length === 2 ? '' : 's'}`;
    const error: ClimberListPolicyError = Object.assign(
        new Error(`${who}: ${message}`),
        { code: 'list-conflict' as const },
    );
    throw error;
}

// Everyone who can't be added to favorites: ignored climbers, plus the ids a
// pending ignored-climber sync is about to bring in.
const blockedFavorites = async (storage: ClimberListStorage): Promise<{ ignored: Set<number>; reserved: Set<number> }> => {
    const values = await storage.get([I.IGNORED_KEY, I.SYNC_KEY]);
    const ignored = I.readList(values[I.IGNORED_KEY]);
    if (!ignored) unavailable();
    // Reserve IDs before a GitHub commit. A favorite added during the upload
    // must not make the later local reconciliation contradict the user's edit.
    const reservedIds = new Set<number>();
    const syncState = values[I.SYNC_KEY];
    const pending = isRecord(syncState) ? syncState.pending : undefined;
    if (pending) {
        const reserved = I.validateEntries(isRecord(pending) ? pending.result : undefined);
        if (!reserved) unavailable();
        for (const entry of reserved) reservedIds.add(entry.cid);
    }
    return { ignored: new Set(ignored.entries.map(entry => entry.cid)), reserved: reservedIds };
};

export const favoriteBlocker = async (storage: ClimberListStorage): Promise<(cid: number) => boolean> => {
    const { ignored, reserved } = await blockedFavorites(storage);
    return cid => ignored.has(cid) || reserved.has(cid);
};

export const assertFavoriteMembership = async (
    storage: ClimberListStorage,
    entries: readonly ClimberListMember[],
): Promise<void> => {
    if (!entries.length) return;
    const { ignored, reserved } = await blockedFavorites(storage);
    const ignoredConflicts = entries.filter(entry => ignored.has(entry.cid));
    if (ignoredConflicts.length) conflict(ignoredConflicts, 'Unignore before adding to favorites.');
    const conflicts = entries.filter(entry => reserved.has(entry.cid));
    if (conflicts.length) conflict(conflicts,
        'Finish or review the pending ignored-climber sync before adding to favorites.');
};

export const assertIgnoredMembership = async (
    storage: ClimberListStorage,
    entries: readonly ClimberListMember[],
): Promise<void> => {
    if (!entries.length) return;
    const values = await storage.get([F.FAVORITES_KEY, F.BUDDY_CACHE_KEY, BUDDY_INTENTS_KEY, FAVORITES_SYNC_KEY]);
    const intents = readBuddyIntents(values[BUDDY_INTENTS_KEY]);
    const unresolved = entries.filter(entry => intents.some(intent => intent.cid === entry.cid));
    if (unresolved.length) conflict(unresolved, 'Check the pending buddy change before ignoring.');
    const favorites = F.readList(values[F.FAVORITES_KEY]);
    if (!favorites) unavailable();
    const rawCache = values[F.BUDDY_CACHE_KEY];
    const rawCacheRecord = isRecord(rawCache) ? rawCache : null;
    const buddies = F.cleanBuddyCache(rawCache);
    if (rawCache != null && (!buddies || !rawCacheRecord || !Array.isArray(rawCacheRecord.entries)
        || buddies.entries.length !== rawCacheRecord.entries.length)) unavailable();
    const protectedIds = new Set([...favorites.entries, ...(buddies?.entries || [])].map(entry => entry.cid));
    const conflicts = entries.filter(entry => protectedIds.has(entry.cid));
    if (conflicts.length) {
        const favoriteIds = new Set(favorites.entries.map(entry => entry.cid));
        const buddyIds = new Set((buddies?.entries || []).map(entry => entry.cid));
        const lists = [conflicts.some(entry => favoriteIds.has(entry.cid)) && 'favorites',
            conflicts.some(entry => buddyIds.has(entry.cid)) && 'your Buddy List'].filter(Boolean).join(' and ');
        conflict(conflicts, `Remove from ${lists} before ignoring.${buddyIds.size
            ? ' Refresh your Buddy List if it changed elsewhere.' : ''}`);
    }
    const syncState = values[FAVORITES_SYNC_KEY];
    const pending = isRecord(syncState) ? syncState.pending : undefined;
    if (pending) {
        const reserved = F.readList({ schemaVersion: F.SCHEMA_VERSION, entries: isRecord(pending) ? pending.result : undefined });
        if (!reserved) unavailable();
        const reservedIds = new Set(reserved.entries.map(entry => entry.cid));
        const reservedConflicts = entries.filter(entry => reservedIds.has(entry.cid));
        if (reservedConflicts.length) conflict(reservedConflicts,
            'Finish or review the pending favorites sync before ignoring.');
    }
};
