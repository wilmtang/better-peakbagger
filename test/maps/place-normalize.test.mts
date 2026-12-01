// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { compareKeys, placeKey, placeWords } from '../../src/maps/place-normalize.ts';

type Vector = { rule: string; input: string; words: string[]; keys: string[] };
const golden = JSON.parse(await readFile(new URL('../fixtures/place-search/normalization-vectors.json', import.meta.url), 'utf8')) as
    { vectors: Vector[]; keyOrder: string[] };

test('the extension normalizes every golden vector exactly as the builder does', () => {
    assert(golden.vectors.length >= 200, 'the plan requires 200 or more vectors');
    const mismatches = golden.vectors.filter(vector => JSON.stringify(placeWords(vector.input)) !== JSON.stringify(vector.words))
        .map(vector => `${vector.rule}: ${vector.input} → ${JSON.stringify(placeWords(vector.input))}, want ${JSON.stringify(vector.words)}`);
    assert.deepEqual(mismatches, []);
    for (const vector of golden.vectors) assert.deepEqual(vector.words.map(placeKey), vector.keys, vector.input);
});

test('keys take whole code points and sort by UTF-8 bytes', () => {
    assert.equal(placeKey('𠀋山岳峰'), '𠀋山岳', 'an astral character counts once');
    assert.deepEqual([...golden.keyOrder].sort(compareKeys), golden.keyOrder);
    // UTF-16 order puts U+FF5E before U+20000; UTF-8 order does not.
    assert(compareKeys('～', '𠀋') < 0 && compareKeys('z', 'é') < 0 && compareKeys('ab', 'abc') < 0);
});
