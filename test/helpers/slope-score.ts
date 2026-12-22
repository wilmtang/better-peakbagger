// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { SLOPE_BANDS, type OverlayTile } from '../../src/maps/map-overlay-providers.ts';

// Independent convolution and band classifier. No candidate pixels participate
// in selecting the reference mask or its steep-cell denominator.
export function scoreSlope(tile: OverlayTile, reference: Float32Array, angles: Float32Array, baseline?: Uint8ClampedArray) {
    const errors: number[] = [], bands = Array.from({length: 6}, () => Array<number>(7).fill(0));
    let steep = 0, hits = 0, missing = 0, falsePositive = 0, oldHits = 0, oldFalsePositive = 0, unknownColor = 0;
    const classify = (value: number) => [20, 30, 35, 40, 45].filter(limit => value >= limit).length;
    const scale = 256 * 2 ** tile.z;
    for (let y = 0; y < 256; y++) {
        const step = 2 * Math.PI * 6378137 / scale / Math.cosh(Math.PI * (1 - 2 * (tile.y * 256 + y + .5) / scale));
        for (let x = 0; x < 256; x++) {
            let east = 0, south = 0;
            for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
                const h = reference[(y + j + 1) * 258 + x + i + 1];
                east += h * i * (j ? 1 : 2);
                south += h * j * (i ? 1 : 2);
            }
            const expected = Math.atan2(Math.hypot(east, south), step * 8) * 180 / Math.PI;
            if (!Number.isFinite(expected)) continue;
            const index = y * 256 + x, actual = angles[index], valid = Number.isFinite(actual) && actual >= 0 && actual <= 90;
            bands[classify(expected)][valid ? classify(actual) : 6]++;
            if (valid) errors.push(Math.abs(actual - expected));
            else missing++;
            if (expected >= 30) { steep++; if (valid && actual >= 30) hits++; }
            else if (valid && actual >= 30) falsePositive++;
            if (!baseline || !baseline[index * 4 + 3]) continue;
            const band = SLOPE_BANDS.find(entry => entry.color.every((value, i) => baseline[index * 4 + i] === value));
            if (!band) unknownColor++;
            else if (band.from >= 30) {
                if (expected >= 30) oldHits++;
                else oldFalsePositive++;
            }
        }
    }
    errors.sort((a, b) => a - b);
    // Nearest-rank percentiles use the lower middle for even counts.
    const percentile = (p: number) => errors[Math.ceil(p * errors.length) - 1] ?? null;
    const median = percentile(.5), p95 = percentile(.95);
    return {paired: errors.length, missing, steep, hits, falsePositive, median, p95,
        baseline: baseline && !unknownColor ? {hits: oldHits, falsePositive: oldFalsePositive} : null, unknownColor, bands};
}
