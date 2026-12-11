// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { createClimberLists } from '../../src/background/climber-lists.ts';
import { createFavoritesStore } from '../../src/background/favorites-store.ts';
import { favoritesListAdapter } from '../../src/background/favorites-sync-adapter.ts';
import type { IgnoredSyncClient } from '../../src/background/climber-list-sync.ts';
import { favoriteClimbers as F } from '../../src/favorites/favorite-climbers.ts';
import * as I from '../../src/favorites/ignored-climbers.ts';
import { harness } from './ignored-sync-harness.mts';
import type { StubMessage } from './page-types.mts';

// Use the real list coordinator and stores with an in-memory pair of GitHub files.
export function climberListsPage(h: ReturnType<typeof harness>, {
    favoritesEnabled = false, access = () => true, favoritesFile = null,
}: { favoritesEnabled?: boolean; access?: () => boolean; favoritesFile?: string | null } = {}) {
    const favorites = createFavoritesStore({ storage: h.storage });
    const client: IgnoredSyncClient = {
        readRootFile: (path, options) => path === favoritesListAdapter.path
            ? Promise.resolve(favoritesFile) : h.client.readRootFile(path, options),
        updateRootFile: async (path, update, message, options) => {
            if (path !== favoritesListAdapter.path) return h.client.updateRootFile(path, update, message, options);
            const content = await update(favoritesFile);
            await options?.beforeCommit?.();
            favoritesFile = content;
            return { sha: 'favorites-head' };
        },
    };
    const coordinator = createClimberLists({ ...h.engineOptions, ignoredStore: h.store, favoritesStore: favorites,
        legacyEnabled: async () => favoritesEnabled,
        getAccess: async () => access() ? { ...await h.engineOptions.getAccess(), client } : { error: { code: 'not-connected' } } });
    return {
        setRemoteFavorites: (text: string | null) => { favoritesFile = text; },
        send: async (message: StubMessage) => {
            if (message.type === F.MUTATION_MESSAGE_TYPE) return favorites.mutate(message.mutation);
            if (message.type === I.MUTATE_MESSAGE) return h.store.mutate(message.mutation);
            return coordinator.action(message);
        },
    };
}
