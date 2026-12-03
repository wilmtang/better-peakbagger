// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Static place data, format 1. The builder (better-peakbagger/places,
// FORMAT.md) writes these files and runs its acceptance gate through this
// decoder, so the two cannot drift. Pure: no DOM or extension APIs.

import type { PlaceKind } from '../standalone/place-search-model.ts';

export const PLACE_DATA_FORMAT = 1;
// The kind index stored in each row.
export const PLACE_DATA_KINDS = ['mountain', 'pass', 'lake', 'reservoir', 'glacier', 'waterway', 'waterfall'] as const satisfies readonly PlaceKind[];

export const MAGIC = { bucket: 'BPBB', directory: 'BPBD', pack: 'BPBP' } as const;

// Client limits. The builder keeps a 20% margin under each.
export const LIMITS = {
    manifestBytes: 2048 - 100,
    signatureBytes: 100,
    compressedBytes: 40 * 1024,
    decompressedBytes: 512 * 1024,
    packDecompressedBytes: 256 * 1024 * 1024,
    keyBytes: 1024,
    maxMerkleDepth: 24,
} as const;

export const COORDINATE_SCALE = 2 ** 24 - 1;
export const ELEVATION_OFFSET = 1001;
export const SIZE_UNIT = 256;
// A split key's head sorts directly after the key; a compound key joins words
// with a space; a locality key appends "|<country>.<admin1>".
export const HEAD = '\u0000';
export const COMPOUND = ' ';
export const LOCALITY = '|';
