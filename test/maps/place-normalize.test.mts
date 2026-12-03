// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { PLACE_NORMALIZATION_SHA256, compareKeys, isUnspaced, placeKey, placeWords, type NormalizeMode } from '../../src/maps/place-normalize.ts';
import { classifyPlaceQuery, createSummitSearch, normalizePlaceName } from '../../src/maps/standalone/place-search-model.ts';

type Vector = { mode: NormalizeMode; rule: string; input: string; words: string[]; keys: string[] };
const golden = JSON.parse(await readFile(new URL('../fixtures/place-search/normalization-vectors.json', import.meta.url), 'utf8')) as
    { specSha256: string; vectors: Vector[]; keyOrder: string[]; unspacedPositions: { word: string; keys: string[] }[] };
const specBytes = await readFile(new URL('../../src/maps/place-normalization.json', import.meta.url));

test('the vectors were built from this exact spec', () => {
    assert.equal(createHash('sha256').update(specBytes).digest('hex'), golden.specSha256,
        'regenerate the vectors with the builder tool after changing place-normalization.json');
    assert.equal(PLACE_NORMALIZATION_SHA256, golden.specSha256, 'update PLACE_NORMALIZATION_SHA256 with the spec');
});

test('the extension normalizes every golden vector exactly as the builder does', () => {
    assert(golden.vectors.length >= 300);
    const mismatches = golden.vectors.filter(vector => JSON.stringify(placeWords(vector.input, vector.mode)) !== JSON.stringify(vector.words))
        .map(vector => `${vector.mode} ${vector.rule}: ${vector.input} → ${JSON.stringify(placeWords(vector.input, vector.mode))}, want ${JSON.stringify(vector.words)}`);
    assert.deepEqual(mismatches, []);
    for (const vector of golden.vectors) assert.deepEqual(vector.words.map(placeKey), vector.keys, vector.input);
    // The search model's name normalizer is the shared one.
    for (const vector of golden.vectors.filter(entry => entry.mode === 'name')) assert.equal(normalizePlaceName(vector.input), vector.words.join(' '));
});

test('keys take whole code points, sort by UTF-8 bytes, and unspaced words get position keys', () => {
    assert.equal(placeKey('𠀋山岳峰'), '𠀋山岳', 'an astral character counts once');
    assert.deepEqual([...golden.keyOrder].sort(compareKeys), golden.keyOrder);
    assert(compareKeys('～', '𠀋') < 0 && compareKeys('z', 'é') < 0 && compareKeys('ab', 'abc') < 0);
    for (const { word, keys } of golden.unspacedPositions) {
        assert(isUnspaced(word));
        assert.deepEqual([...new Set(Array.from(word, (_, i) => placeKey(Array.from(word).slice(i).join(''))))].sort(), keys);
    }
    assert.equal(isUnspaced('rainier'), false);
});

test('summit search keeps postal localities and half-typed words literal', () => {
    const peaks = [
        { id: 1, item: 'Q1', name: 'Granite Peak', latitude: 45.16, longitude: -109.81, elevation: 3904, unitedStates: true },
        { id: 2, item: 'Q2', name: 'Crazy Peak', latitude: 46.02, longitude: -110.28, elevation: 3416, unitedStates: true },
        { id: 3, item: 'Q3', name: 'Stuart Peak', latitude: 47.47, longitude: -120.9, elevation: 2870, unitedStates: true },
    ];
    const metadata = new Map([[1, [1, 'Montana, United States', []] as const], [2, [2, 'Montana, United States', []] as const],
        [3, [3, 'Washington, United States', []] as const]]);
    const search = createSummitSearch(peaks as never, metadata as never, '2026-11-30');
    const names = (query: string) => {
        const classified = classifyPlaceQuery(query);
        assert.equal(classified.kind, 'name', query);
        return search(classified.kind === 'name' ? classified.query : { name: '' }, null, null).map(hit => hit.name);
    };
    assert.deepEqual(names('Granite, MT'), ['Granite Peak'], '", MT" means Montana, not "mount"');
    assert.deepEqual(names('Cr'), ['Crazy Peak'], 'a half-typed "Cr" is not yet "creek"');
    assert.deepEqual(names('St'), ['Stuart Peak'], 'a half-typed "St" is not yet "saint"');
    const pk = classifyPlaceQuery('Pk');
    assert(pk.kind === 'name' && pk.query.name === 'Pk' && !pk.query.type, '"Pk" is a name, not a category');
});
