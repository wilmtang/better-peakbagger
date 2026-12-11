// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { favoriteClimbers as F, FAVORITES_SYNC_KEY, type FavoriteClimberEntry } from '../favorites/favorite-climbers.ts';
import { parseListFile, MAX_BYTES } from '../favorites/climber-files.ts';
import { mergeFavoritesLists } from '../favorites/favorite-list-merge.ts';
import type { ClimberListSyncAdapter } from './climber-list-sync.ts';

export const favoritesListAdapter: ClimberListSyncAdapter<FavoriteClimberEntry> = {
    listKey: F.FAVORITES_KEY,
    stateKey: FAVORITES_SYNC_KEY,
    path: 'favorite-climbers.json',
    maxBytes: MAX_BYTES,
    limit: F.LIMIT,
    alarms: { periodic: 'bpb-favorites-sync', changes: 'bpb-favorites-sync-changes' },
    copy: { list: 'Favorites', listLower: 'favorites', noun: 'favorites' },
    revisioned: false,
    deferRestoreBaseline: true,
    validateEntries: entries => F.readList({ schemaVersion: 1, entries })?.entries ?? null,
    signature: entries => F.backupSignature({ schemaVersion: 1, entries: [...entries].sort((a, b) => a.cid - b.cid) }),
    undoSignature: entries => F.backupSignature({ schemaVersion: 1, entries }),
    parseBackup(text) {
        try { return parseListFile('favorites', text).entries; }
        catch { return null; }
    },
    serializeBackup(entries) {
        const favorites = { schemaVersion: 1, entries };
        return F.serializeBackup(F.buildBackupPayload(favorites, { exportedAt: new Date().toISOString() }));
    },
    mergeLists: mergeFavoritesLists,
    membershipChanges: F.membershipChanges,
    storedList: ({ entries }) => ({ schemaVersion: 1, entries }),
};
