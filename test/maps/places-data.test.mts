// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The static place-data decoder against a signed build from the data
// repository's builder (better-peakbagger/places, tests/extension_fixture.py):
// a synthetic extract with crowded names, so keys split, continue and truncate.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import { byteReader, frontCoded, PlaceDataError } from '../../src/maps/places-data/binary.ts';
import { bucketFor, decodeDirectory } from '../../src/maps/places-data/directory.ts';
import { gunzipBounded } from '../../src/maps/places-data/gzip.ts';
import { matchRows, planLookup, type QualifierTable } from '../../src/maps/places-data/lookup.ts';
import {
    bucketPath, directoryPath, manifestMatchesClient, parseManifest, readBucket, readDirectory, verifyManifestSignature,
} from '../../src/maps/places-data/manifest.ts';
import { decodeRows, type PlaceRow } from '../../src/maps/places-data/rows.ts';

const root = new URL('../fixtures/place-search/static/', import.meta.url);
const fixture = (path: string) => readFile(new URL(path, root));
const manifestBytes = await fixture('manifest.json');
const signature = await fixture('manifest.sig');
const keys = JSON.parse(await fixture('test-keys.json').then(String)) as Record<string, string>;
const qualifiers = JSON.parse(await fixture('qualifiers.json').then(String)).qualifiers as QualifierTable;
const manifest = parseManifest(manifestBytes);
const directory = await readDirectory(manifest, await fixture(directoryPath(manifest)));
const bucket = async (index: number) => readBucket(manifest, index, await fixture(bucketPath(manifest, index)));
const rejects = (promise: Promise<unknown>) => assert.rejects(promise, PlaceDataError);

async function search(query: string, complete = true): Promise<PlaceRow[]> {
    const plan = planLookup(directory, qualifiers, query, complete);
    return plan ? matchRows((await Promise.all(plan.buckets.map(bucket))).flat(), plan) : [];
}
const shown = async (query: string, complete = true) => (await search(query, complete)).slice(0, 12).map(row => row.geonamesId);

test('the builder signature verifies with WebCrypto Ed25519 and only for the pinned key', async () => {
    assert.equal(await verifyManifestSignature(manifestBytes, signature, keys), true);
    const tampered = Buffer.from(String(manifestBytes).replace('"serial":1', '"serial":2'));
    assert.equal(await verifyManifestSignature(tampered, signature, keys), false);
    assert.equal(await verifyManifestSignature(manifestBytes, signature, {}), false);
    assert.equal(await verifyManifestSignature(manifestBytes, Buffer.from('not base64!'), keys), false);
    assert.equal(await verifyManifestSignature(manifestBytes, Buffer.alloc(200, 65), keys), false);
    assert.equal(await verifyManifestSignature(manifestBytes, signature, { [manifest.keyId]: 'AAAA' }), false);
});

test('the manifest is parsed strictly and built under this normalization', () => {
    assert.equal(manifestMatchesClient(manifest), true);
    assert.equal(manifest.base, `v/${manifest.version}/`);
    const value = JSON.parse(String(manifestBytes)) as Record<string, unknown>;
    const variant = (change: (copy: Record<string, unknown>) => void) => {
        const copy = structuredClone(value);
        change(copy);
        return Buffer.from(JSON.stringify(copy));
    };
    for (const change of [
        (copy: Record<string, unknown>) => { copy.extra = 1; },
        (copy: Record<string, unknown>) => { copy.format = 2; },
        (copy: Record<string, unknown>) => { copy.base = '../v/'; },
        (copy: Record<string, unknown>) => { (copy.directory as Record<string, unknown>).path = '../dir.bin.gz'; },
        (copy: Record<string, unknown>) => { (copy.buckets as Record<string, unknown>).depth = 40; },
        (copy: Record<string, unknown>) => { (copy.buckets as Record<string, unknown>).count = 1e9; },
        (copy: Record<string, unknown>) => { copy.serial = -1; },
        (copy: Record<string, unknown>) => { copy.retired = 'no'; },
        (copy: Record<string, unknown>) => { copy.base = 'v/2020-01-01.1/'; },
        (copy: Record<string, unknown>) => { copy.notAfter = copy.created; },
    ]) assert.throws(() => parseManifest(variant(change)), PlaceDataError);
    assert.throws(() => parseManifest(Buffer.alloc(4096, 32)), PlaceDataError);
    assert.throws(() => parseManifest(Buffer.from('{')), PlaceDataError);
});

test('the directory and every bucket match the manifest hash and Merkle root', async () => {
    assert.equal(directory.firstKeys.length, manifest.buckets.count);
    assert(directory.splits.size > 10 && directory.truncated.some(Boolean));
    const directoryFile = Buffer.from(await fixture(directoryPath(manifest)));
    directoryFile[directoryFile.length - 9]! ^= 1;
    await rejects(readDirectory(manifest, directoryFile));
    let rows = 0;
    for (let index = 0; index < manifest.buckets.count; index++) rows += (await bucket(index)).length;
    assert(rows > 300);
    const first = await fixture(bucketPath(manifest, 0));
    await rejects(readBucket(manifest, 1, first));
    const raw = Buffer.from(await gunzipBounded(first, 1 << 20));
    raw[8]! ^= 1;
    await rejects(readBucket(manifest, 0, gzipSync(raw)));
});

test('rows carry names, kinds, coordinates, localities and identifiers', async () => {
    const [rainier] = await search('Mt Rainier');
    assert.equal(rainier?.display, 'Mount Rainier');
    assert.equal(rainier?.kind, 'mountain');
    assert.equal(rainier?.elevation, 4392);
    assert.equal(rainier?.peakbaggerId, 2296);
    assert.deepEqual([rainier?.locality.countryCode, rainier?.locality.postal, rainier?.locality.admin2], ['US', 'WA', 'Pierce County']);
    assert(Math.abs(rainier!.lat - 46.85289) < 2e-5 && Math.abs(rainier!.lon + 121.76043) < 3e-5);
    const [tahoma] = await search('Tahoma');
    assert.equal(tahoma?.geonamesId, 5807840);
    assert.equal(tahoma?.canonical, false);
    assert.equal(tahoma?.display, 'Mount Rainier');
    const serene = await search('Lake Serene, WA');
    assert.deepEqual(serene.map(row => row.near).sort(), ['Index', 'Lynnwood']);
});

test('lookups follow split keys, compound and locality continuations, and heads', async () => {
    for (const query of ['Bear Lake, UT', 'Bear Lake, State UT']) assert((await shown(query)).some(id => id >= 910000025 && id <= 910000045), query);
    assert.deepEqual((await search('Bear Lake, UT')).every(row => row.locality.postal === 'UT'), true);
    assert((await shown('Bear Creek, MT')).includes(910000074));
    assert.equal((await shown('Bear'))[0], 910000289, 'the exact name leads a truncated head');
    assert.equal(planLookup(directory, qualifiers, 'Bear', true)?.truncated, true);
    assert.deepEqual(await shown('K2'), [1114951]);
    assert((await shown('乔戈里峰')).includes(1114951));
    assert((await shown('Чогори')).includes(1114951));
    assert((await shown('Bearpaw Peak 3, NM')).includes(910000256));
});

test('review regressions: shared qualifiers, country qualifiers, prototype words and unspaced positions', async () => {
    // "State UT" names a US state and a French region: both are read.
    const shared = await search('Bear Lake, State UT');
    assert.deepEqual(new Set(shared.map(row => row.locality.countryCode)), new Set(['US', 'FR']));
    assert.equal(planLookup(directory, qualifiers, 'Bear Lake, State UT', true)?.buckets.length, 2);
    // A country stops at a split locality key; its truncated head previews the
    // most notable rows of every state, not the alphabetically first states.
    for (const query of ['Bear Lake, US', 'Bear Lake, United States', 'Bear Lake, USA']) {
        const rows = await search(query);
        assert(rows.length && rows.every(row => row.locality.countryCode === 'US'), query);
        assert(rows.some(row => row.locality.postal > 'ID'), `${query}: ${rows.map(row => row.locality.postal)}`);
        assert.equal(planLookup(directory, qualifiers, query, true)?.truncated, true);
        assert.deepEqual(rows.map(row => row.notability), rows.map(row => row.notability).sort((a, b) => b - a));
    }
    assert.deepEqual(await shown('Constructor Peak'), [910000291]);
    assert.deepEqual(await shown('Bear Lake, constructor'), []);
    assert.deepEqual(await shown('风景区'), [910000292]);
    assert.deepEqual(await shown('黄山'), [910000292]);
});

test('typing keeps half-typed words out of keys until they can resolve', () => {
    assert.equal(planLookup(directory, qualifiers, 'K', false), null);
    assert.equal(planLookup(directory, qualifiers, 'K2', false), null, 'a two-letter word still being typed');
    assert.notEqual(planLookup(directory, qualifiers, 'K2', true), null);
    const half = planLookup(directory, qualifiers, 'Bear La', false);
    assert.deepEqual(half?.words, ['bear']);
    const whole = planLookup(directory, qualifiers, 'Bear Lake', false);
    assert.deepEqual(whole?.words, ['bear', 'lake']);
    assert.deepEqual(planLookup(directory, qualifiers, 'Mt Rainier', false)?.words, ['mount', 'rainier']);
    assert.deepEqual(planLookup(directory, qualifiers, 'Rainier Mt', false)?.lastWord, ['mt', 'mount']);
    assert.deepEqual(planLookup(directory, qualifiers, 'Carbon Cr', false)?.lastWord, ['cr', 'creek']);
});

test('directory lookups compare keys by UTF-8 bytes', () => {
    const byteKeys = ['a', 'z', 'é', '乔', '\u{20000}'].map(key => new TextEncoder().encode(key));
    const synthetic = { ...directory, firstKeys: byteKeys };
    assert.equal(bucketFor(synthetic, 'zz'), 1);
    assert.equal(bucketFor(synthetic, 'ﬀ'), 3, 'U+FB00 sorts after 乔 in UTF-8, before an astral key');
    assert.equal(bucketFor(synthetic, '\u{20001}'), 4);
    assert.equal(bucketFor(synthetic, '\u0000'), 0);
});

test('offline packs decode with the bucket row format and match their listing', async () => {
    const listing = JSON.parse(String(await fixture(`${manifest.base}packs.json`))) as
        { packs: { file: string; rows: number; sha256: string; bytes: number }[] };
    assert.equal(createHash('sha256').update(await fixture(`${manifest.base}packs.json`)).digest('hex'), manifest.packs.sha256);
    const entry = listing.packs.find(pack => pack.file.endsWith('-na-summits.bin.gz'))!;
    const data = await fixture(entry.file);
    assert.equal(createHash('sha256').update(data).digest('hex'), entry.sha256);
    const raw = await gunzipBounded(data, 1 << 24);
    const rows = decodeRows(raw, 'pack');
    assert.equal(rows.length, entry.rows);
    assert(rows.every(row => row.kind === 'mountain' || row.kind === 'pass'));
    assert.throws(() => decodeRows(raw, 'bucket'), PlaceDataError, 'a pack is not a bucket');
});

test('the bounded reader rejects hostile input', async () => {
    assert.throws(() => byteReader(Uint8Array.of(0x80, 0x00)).varint(), PlaceDataError, 'overlong');
    assert.throws(() => byteReader(Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01)).varint(), PlaceDataError);
    assert.throws(() => byteReader(Uint8Array.of(0x05, 1)).bytes(5), PlaceDataError);
    assert.throws(() => byteReader(Uint8Array.of(0x7f)).count(), PlaceDataError, 'count past the end');
    assert.throws(() => frontCoded(byteReader(Uint8Array.of(2, 0, 1, 98, 0, 1, 97)), 'strict'), PlaceDataError, 'out of order');
    assert.throws(() => frontCoded(byteReader(Uint8Array.of(1, 3, 1, 97)), 'strict'), PlaceDataError, 'shares too much');
    assert.throws(() => decodeDirectory(Uint8Array.of(66, 80, 66, 68, 1, 9)), PlaceDataError, 'wrong key length');
    await rejects(gunzipBounded(Uint8Array.of(1, 2, 3), 10));
    await rejects(gunzipBounded(gzipSync(Buffer.alloc(100_000)), 50_000));
    await rejects(gunzipBounded(gzipSync(Buffer.from('ok')).subarray(0, 20), 100));
    const payload = await gunzipBounded(await fixture(bucketPath(manifest, 0)), 1 << 20);
    assert.throws(() => decodeRows(payload, 'bucket'), PlaceDataError, 'a proof is trailing data to the row decoder');
});
