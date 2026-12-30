// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The compact form of the packaged time zone borders. scripts/time-zone-borders.mts
// writes it during the build and time-zone-at.ts reads it on the page.
export interface TimeZoneBorders {
    // Degrees in one grid step, counted from -180, -90.
    readonly step: number;
    readonly zones: readonly string[];
    // Eight numbers for each border; see `Border` in time-zone-at.ts.
    readonly borders: string;
    // Every border's points in turn, each as a step from the one before.
    readonly points: string;
}

// Signed integers in base 46. The upper half of the 92 symbols means another
// digit follows. The symbols are printable ASCII without quotes or backslash.
const BASE = 46;
const symbol = (value: number): string => String.fromCharCode(value + 35 === 92 ? 33 : value + 35);

export function encodeNumber(value: number): string {
    let rest = value < 0 ? -2 * value - 1 : 2 * value;
    let text = '';
    for (; rest >= BASE; rest = Math.floor(rest / BASE)) text += symbol(rest % BASE + BASE);
    return text + symbol(rest);
}

export function numberReader(text: string, start = 0) {
    let at = start;
    return {
        position: () => at,
        next(): number {
            let value = 0;
            for (let place = 1; ; place *= BASE) {
                const code = text.charCodeAt(at++);
                const digit = code === 33 ? 57 : code - 35;
                if (!(digit >= BASE)) {
                    value += digit * place;
                    return value % 2 ? -(value + 1) / 2 : value / 2;
                }
                value += (digit - BASE) * place;
            }
        },
    };
}
