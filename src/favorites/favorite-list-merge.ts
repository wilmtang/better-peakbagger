// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { favoriteClimbers, type FavoriteClimberEntry } from './favorite-climbers.ts';
import { mergeClimberEntries, type MergeChoice, type MergeListsResult } from './ignored-climbers.ts';

const entrySignature = (entry: FavoriteClimberEntry | undefined): string =>
    entry ? JSON.stringify([entry.cid, entry.name, entry.addedAt, entry.source]) : 'absent';

// Two devices can independently absorb the same Buddy at different times.
// Membership agrees. Pick a stable entry for conflicting edits to its metadata.
const preferredMetadata = (left: FavoriteClimberEntry, right: FavoriteClimberEntry): FavoriteClimberEntry => {
    if (left.addedAt !== right.addedAt) return left.addedAt < right.addedAt ? left : right;
    if (left.source !== right.source) return left.source === 'manual' ? left : right;
    const leftName = Array.from(left.name), rightName = Array.from(right.name);
    for (let i = 0; i < Math.min(leftName.length, rightName.length); i++) {
        if (leftName[i] !== rightName[i]) return leftName[i].codePointAt(0)! < rightName[i].codePointAt(0)! ? left : right;
    }
    return leftName.length <= rightName.length ? left : right;
};

export const mergeFavoritesLists = (
    base: readonly FavoriteClimberEntry[],
    local: readonly FavoriteClimberEntry[],
    remote: readonly FavoriteClimberEntry[],
    choices: Readonly<Record<number, MergeChoice>> = {},
): MergeListsResult<FavoriteClimberEntry> =>
    mergeClimberEntries(favoriteClimbers.LIMIT, entrySignature, base, local, remote, choices, preferredMetadata);
