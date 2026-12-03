// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which bucket answers a query, and which of its rows match (FORMAT.md,
// "Client lookup"). The builder's acceptance gate runs this module, so the
// rules here are the ones the published data is measured against.

import { PLACE_ABBREVIATIONS, PLACE_KEY_LENGTH, QUERY_SYNONYMS, isUnspaced, placeWords } from '../place-normalize.ts';
import { bucketFor, type PlaceDirectory } from './directory.ts';
import { COMPOUND, HEAD, LOCALITY } from './format.ts';
import type { PlaceRow } from './rows.ts';

// Normalized qualifier ("wa", "brazil") → locality codes ("us.wa", "br.").
export type QualifierTable = Readonly<Record<string, readonly string[]>>;

export interface LookupPlan {
    // Every bucket to read; a qualifier that names several places reads one each.
    buckets: readonly number[];
    // A bucket holds only the most important rows of a crowded key.
    truncated: boolean;
    // Every typed word must prefix a word of the row; the last word may also
    // be read as an abbreviation or synonym.
    words: readonly string[];
    lastWord: readonly string[];
    // A typed qualifier's words, and the locality codes it names.
    qualifier: readonly string[];
    codes: readonly string[];
}

// A qualifier shared by more places than this ("Central") keeps to the name's buckets.
export const MAX_LOOKUP_BUCKETS = 4;
const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined => Object.hasOwn(table, key) ? table[key] : undefined;

const codePoints = (value: string) => Array.from(value);
const prefix = (value: string, length: number) => codePoints(value).slice(0, length).join('');

// The ways a typed string can resolve, each a set of buckets that together
// hold every match. A string that ends at a split key continues with each
// other typed word (any one branch holds the rows with every word), then with
// each code of a typed locality (the codes partition the rows, so all are
// read), and otherwise reads that key's head.
function walk(directory: PlaceDirectory, string: string, others: readonly string[], places: readonly string[]): number[][] {
    const length = codePoints(string).length;
    if (length < PLACE_KEY_LENGTH) return [[bucketFor(directory, string)]];
    let key = prefix(string, PLACE_KEY_LENGTH);
    while (directory.splits.has(key)) {
        if (codePoints(key).length >= length) {
            if (!string.includes(COMPOUND) && !string.includes(LOCALITY) && others.length) {
                return others.flatMap(other => walk(directory, string + COMPOUND + other, others.filter(word => word !== other), places));
            }
            if (!string.includes(LOCALITY) && places.length) {
                return [[...new Set(places.flatMap(code => walk(directory, string + LOCALITY + code, [], []).flat()))]];
            }
            return [[bucketFor(directory, key + HEAD)]];
        }
        key = prefix(string, codePoints(key).length + 1);
    }
    return [[bucketFor(directory, key)]];
}

// complete: the person finished typing (Enter or a chosen suggestion), so the
// last word is whole and its abbreviation applies.
export function planLookup(directory: PlaceDirectory, qualifiers: QualifierTable, query: string, complete: boolean): LookupPlan | null {
    const comma = query.indexOf(',');
    const name = comma < 0 ? query : query.slice(0, comma);
    const qualifierText = comma < 0 ? '' : query.slice(comma + 1);
    let words = placeWords(name, complete ? 'name' : 'query');
    if (!words.length) return null;
    const last = words.at(-1)!;
    // A half-typed generic word under the cursor ("Bear La") adds nothing yet;
    // a whole one ("Bear Lake") still continues a compound key.
    if (!complete && words.length > 1 && !directory.generic.has(last) && [...directory.generic].some(word => word.startsWith(last))) {
        words = words.slice(0, -1);
    }
    const usable = words.filter(word => !directory.generic.has(word) && codePoints(word).length >= 2);
    const candidates = usable.length ? usable : words.slice(0, 1);
    const qualifier = placeWords(qualifierText, 'locality');
    const places = qualifier.length ? own(qualifiers, qualifier.join(' ')) ?? [] : [];
    const options: { buckets: number[]; truncated: boolean; wide: boolean; size: number }[] = [];
    for (const word of candidates) {
        const length = codePoints(word).length;
        // A short word still being typed is not an exact key yet.
        if (length < 2 || length < PLACE_KEY_LENGTH && !complete && word === words.at(-1)) continue;
        for (const buckets of walk(directory, word, words.filter(other => other !== word), places)) {
            options.push({
                buckets, truncated: buckets.some(bucket => directory.truncated[bucket]!), wide: buckets.length > MAX_LOOKUP_BUCKETS,
                size: buckets.reduce((total, bucket) => total + directory.sizes[bucket]!, 0),
            });
        }
    }
    // Prefer complete buckets, then few enough to fetch, then the fewest bytes.
    const [best] = options.sort((a, b) => Number(a.truncated) - Number(b.truncated) || Number(a.wide) - Number(b.wide)
        || a.size - b.size || a.buckets[0]! - b.buckets[0]!);
    if (!best) return null;
    const buckets = best.wide ? best.buckets.slice(0, MAX_LOOKUP_BUCKETS) : best.buckets;
    const finalWord = words.at(-1)!;
    const typed = complete ? [finalWord] : [finalWord, own(PLACE_ABBREVIATIONS, finalWord), own(QUERY_SYNONYMS, finalWord)]
        .filter((word): word is string => !!word);
    return { buckets, truncated: best.truncated || best.wide, words, lastWord: [...new Set(typed)], qualifier, codes: places };
}

// Rank order: an exact name first, then notability, preferred name, height and ID.
const importance = (a: PlaceRow, b: PlaceRow) => b.notability - a.notability || Number(b.canonical) - Number(a.canonical)
    || (b.elevation ?? 0) - (a.elevation ?? 0) || a.geonamesId - b.geonamesId;

// A typed word matches the start of a row word, or anywhere inside a word of
// an unspaced script, where the builder also keys every position.
const matchesWord = (row: PlaceRow, word: string) =>
    row.words.some(candidate => candidate.startsWith(word) || isUnspaced(candidate) && candidate.includes(word));

// rows: those of every bucket in the plan.
export function matchRows(rows: readonly PlaceRow[], plan: LookupPlan): PlaceRow[] {
    const leading = plan.words.slice(0, -1);
    const matches = rows.filter(row =>
        leading.every(word => matchesWord(row, word))
        && plan.lastWord.some(word => matchesWord(row, word))
        && (plan.qualifier.every(word => row.locality.words.has(word)) || plan.codes.includes(`${row.locality.countryCode.toLowerCase()}.`)
            || !!row.locality.postal && plan.codes.includes(`us.${row.locality.postal.toLowerCase()}`)));
    const exact = plan.words.join(' ');
    const ranked = matches.sort((a, b) => Number(b.words.join(' ') === exact) - Number(a.words.join(' ') === exact) || importance(a, b));
    const seen = new Set<number>();
    return ranked.filter(row => !seen.has(row.geonamesId) && !!seen.add(row.geonamesId));
}
