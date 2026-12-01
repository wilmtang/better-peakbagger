// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Place-name normalization shared with the place-data builder. The rules live
// in place-normalization.json so both implementations read the same data, and
// test/fixtures/place-search/normalization-vectors.json pins their output.

import spec from './place-normalization.json' with { type: 'json' };

const ranges = (pairs: readonly (readonly string[])[]) => pairs.map(([from, to]) => [parseInt(from!, 16), parseInt(to!, 16)] as const);
const LATIN_BASES = ranges(spec.latinBases);
const DROP_MARKS = ranges(spec.dropMarks);
const inRanges = (code: number, list: readonly (readonly [number, number])[]) => list.some(([from, to]) => code >= from && code <= to);
const FOLD_LETTERS: Readonly<Record<string, string>> = spec.foldLetters;
const FOLD_ARABIC: Readonly<Record<string, string>> = spec.foldArabic;
const APOSTROPHES = new Set(Array.from(spec.apostrophes));
const ABBREVIATIONS: Readonly<Record<string, string>> = spec.abbreviations;
const MARK = /\p{M}/u;
const SEPARATOR = new RegExp(`[${spec.separatorCategories.map(category => `\\p{${category}}`).join('')}]`, 'u');
export const PLACE_KEY_LENGTH = spec.keyLength;

// The normalized words of a place name or query.
export function placeWords(value: string): string[] {
    const kept: string[] = [];
    let latinBase = false;
    const bare = Array.from(value, char => APOSTROPHES.has(char) ? '' : char).join('');
    for (const char of bare.normalize('NFKD')) {
        const code = char.codePointAt(0)!;
        if (MARK.test(char)) {
            if (latinBase || inRanges(code, DROP_MARKS)) continue;
            kept.push(char); continue;
        }
        latinBase = inRanges(code, LATIN_BASES);
        kept.push(char);
    }
    let text = '';
    for (const char of kept.join('').toLowerCase()) {
        const folded = FOLD_LETTERS[char] ?? char;
        text += FOLD_ARABIC[folded] ?? folded;
    }
    const words: string[] = [];
    let word = '';
    for (const char of text.normalize('NFC')) {
        if (APOSTROPHES.has(char)) continue;
        if (SEPARATOR.test(char)) { if (word) words.push(word); word = ''; }
        else word += char;
    }
    if (word) words.push(word);
    return words.map(entry => ABBREVIATIONS[entry] ?? entry);
}

export const normalizePlace = (value: string) => placeWords(value).join(' ');

// A word's index key: its first code points, never half a surrogate pair.
export const placeKey = (word: string) => Array.from(word).slice(0, PLACE_KEY_LENGTH).join('');

const encoder = new TextEncoder();
// Keys and directory entries sort by UTF-8 bytes in every implementation.
export function compareKeys(a: string, b: string) {
    const left = encoder.encode(a), right = encoder.encode(b);
    for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
    return left.length - right.length;
}
