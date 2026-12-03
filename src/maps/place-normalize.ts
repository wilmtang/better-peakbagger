// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Place-name normalization shared with the place-data builder. The rules live
// in place-normalization.json so both implementations read the same data, and
// test/fixtures/place-search/normalization-vectors.json pins their output.

import spec from './place-normalization.json' with { type: 'json' };

type Range = readonly [number, number];
const ranges = (pairs: readonly (readonly string[])[]): Range[] => pairs.map(([from, to]) => [parseInt(from!, 16), parseInt(to!, 16)]);
const inRanges = (code: number, list: readonly Range[]) => list.some(([from, to]) => code >= from && code <= to);
const LATIN_BASES = ranges(spec.latinBases);
const DROP_MARKS = ranges(spec.dropMarks);
const UNSPACED = ranges(spec.unspacedRanges);
const THOUSANDS = new Set(Array.from(spec.thousandsSeparators));
const DELETE = new Set(Array.from(spec.deleteChars));
const SPLIT = new Set(Array.from(spec.splitChars));
// Null-prototype tables: a word such as "constructor" must not reach Object.prototype.
const table = (entries: Record<string, string>): Readonly<Record<string, string>> => Object.freeze(Object.assign(Object.create(null) as Record<string, string>, entries));
const PRE_FOLD = table(spec.preFold);
const FOLD_LETTERS = table(spec.foldLetters);
const FOLD_ARABIC = table(spec.foldArabic);
export const PLACE_ABBREVIATIONS = table(spec.abbreviations);
export const QUERY_SYNONYMS = table(spec.querySynonyms);
const DIGIT_ZEROS = spec.digitZeros.map(zero => parseInt(zero, 16));
const MARK = /\p{M}/u, DIGIT = /\p{Nd}/u, FORMAT = /\p{Cf}/u;
const SEPARATOR = new RegExp(`[${spec.separatorCategories.map(category => `\\p{${category}}`).join('')}]`, 'u');
export const PLACE_KEY_LENGTH = spec.keyLength;
// SHA-256 of place-normalization.json; place data built under other rules is refused.
// test/maps/place-normalize.test.mts pins it to the file.
export const PLACE_NORMALIZATION_SHA256 = '1e437e57be226b874e75ec76ddd309ab5c5092a3fab3f515856d3611002052d9';

// name: data-side names, every abbreviation expanded. query: what a person
// typed; the last word stays literal while it may still be growing ("Cr" is
// not yet "creek"). locality: qualifiers such as ", MT" are never expanded.
export type NormalizeMode = 'name' | 'query' | 'locality';

const asciiDigit = (char: string) => {
    const code = char.codePointAt(0)!;
    for (const zero of DIGIT_ZEROS) if (code >= zero && code <= zero + 9) return String(code - zero);
    return char;
};

function rawPass(value: string) {
    const chars = Array.from(value);
    let out = '';
    for (let i = 0; i < chars.length; i++) {
        const char = chars[i]!;
        if (THOUSANDS.has(char) && i > 0 && i + 1 < chars.length && DIGIT.test(chars[i - 1]!) && DIGIT.test(chars[i + 1]!)) continue;
        if (DELETE.has(char)) continue;
        out += PRE_FOLD[char] ?? char;
    }
    return out;
}

function words(value: string): string[] {
    // ASCII needs none of the Unicode steps; this keeps summit indexing fast.
    if (/^[\x00-\x7f]*$/.test(value)) return value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const kept: string[] = [];
    let latinBase = false;
    for (const char of value.normalize('NFKD')) {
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
    const result: string[] = [];
    let word = '';
    for (const char of text.normalize('NFC')) {
        if (DELETE.has(char) || FORMAT.test(char) && !SPLIT.has(char)) continue;
        if (SPLIT.has(char) || SEPARATOR.test(char)) { if (word) result.push(word); word = ''; }
        else word += asciiDigit(char);
    }
    if (word) result.push(word);
    return result;
}

// The normalized words of a place name, query or locality.
export function placeWords(value: string, mode: NormalizeMode = 'name'): string[] {
    const list = words(rawPass(value));
    if (mode === 'locality') return list;
    const typing = mode === 'query' && !/[\p{Z}\p{P}\p{S}]$/u.test(value);
    return list.map((entry, index) => typing && index === list.length - 1 ? entry : PLACE_ABBREVIATIONS[entry] ?? entry);
}

export const normalizePlace = (value: string, mode: NormalizeMode = 'name') => placeWords(value, mode).join(' ');

// A word's index key: its first code points, never half a surrogate pair.
export const placeKey = (word: string) => Array.from(word).slice(0, PLACE_KEY_LENGTH).join('');

// Whether a word is written without spaces, so it also gets position keys.
export const isUnspaced = (word: string) => Array.from(word).some(char => inRanges(char.codePointAt(0)!, UNSPACED));

const encoder = new TextEncoder();
// Keys and directory entries sort by UTF-8 bytes in every implementation.
export function compareKeys(a: string, b: string) {
    const left = encoder.encode(a), right = encoder.encode(b);
    for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
    return left.length - right.length;
}
