// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The signed manifest and the files it vouches for (FORMAT.md, "Manifest").
// manifest.sig is a base64 Ed25519 signature over the exact manifest bytes.

import { PLACE_NORMALIZATION_SHA256 } from '../place-normalize.ts';
import { decodeUtf8, fail, fromHex, hex } from './binary.ts';
import { decodeDirectory, type PlaceDirectory } from './directory.ts';
import { LIMITS, PLACE_DATA_FORMAT } from './format.ts';
import { gunzipBounded } from './gzip.ts';
import { verifyProof } from './merkle.ts';
import { decodeRows, type PlaceRow } from './rows.ts';

export interface PlaceManifest {
    format: 1;
    version: string;
    serial: number;
    keyId: string;
    created: string;
    notAfter: string;
    source: string;
    normalization: string;
    base: string;
    directory: { path: string; sha256: string; bytes: number };
    buckets: { path: string; count: number; depth: number; merkleRoot: string };
    packs: { path: string; sha256: string; bytes: number };
    retired: boolean;
    attribution: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHA = /^[0-9a-f]{64}$/;
const PATH = /^(?:[a-z0-9][a-z0-9._-]{0,63}\/)*[a-z0-9][a-z0-9._-]{0,63}$/;
const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail('Manifest field is not an object');
const keys = (value: Record<string, unknown>, expected: readonly string[]) => {
    const actual = Object.keys(value).sort();
    if (actual.length !== expected.length || actual.some((key, index) => key !== [...expected].sort()[index])) fail('Unexpected manifest fields');
};
const text = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value) ? value : fail('Invalid manifest field');
const whole = (value: unknown, max: number) => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max ? value as number : fail('Invalid manifest number');
const file = (value: unknown) => {
    const entry = record(value);
    keys(entry, ['bytes', 'path', 'sha256']);
    return { path: text(entry.path, PATH), sha256: text(entry.sha256, SHA), bytes: whole(entry.bytes, LIMITS.compressedBytes) };
};

// Structure only. Freshness (notAfter, serial replay) is the caller's policy.
export function parseManifest(bytes: Uint8Array): PlaceManifest {
    if (bytes.length > LIMITS.manifestBytes) fail('Manifest too large');
    let value: unknown;
    try { value = JSON.parse(decodeUtf8(bytes)); } catch (error) { if (error instanceof Error && error.name === 'PlaceDataError') throw error; fail('Manifest is not JSON'); }
    const manifest = record(value);
    if (manifest.format !== PLACE_DATA_FORMAT) fail('Unsupported place data format');
    keys(manifest, ['attribution', 'base', 'buckets', 'created', 'directory', 'format', 'keyId', 'normalization', 'notAfter', 'packs', 'retired', 'serial', 'source', 'version']);
    const buckets = record(manifest.buckets);
    keys(buckets, ['count', 'depth', 'merkleRoot', 'path']);
    const depth = whole(buckets.depth, LIMITS.maxMerkleDepth);
    const count = whole(buckets.count, 2 ** depth);
    if (count < 1 || depth < 1) fail('Manifest lists no buckets');
    const { retired, attribution } = manifest;
    if (typeof retired !== 'boolean' || typeof attribution !== 'string' || attribution.length > 300) return fail('Invalid manifest field');
    const result: PlaceManifest = {
        format: PLACE_DATA_FORMAT,
        version: text(manifest.version, /^\d{4}-\d{2}-\d{2}\.[1-9]\d{0,2}$/),
        serial: whole(manifest.serial, Number.MAX_SAFE_INTEGER),
        keyId: text(manifest.keyId, /^[0-9a-f]{16}$/),
        created: text(manifest.created, DATE), notAfter: text(manifest.notAfter, DATE), source: text(manifest.source, DATE),
        normalization: text(manifest.normalization, SHA),
        base: text(manifest.base, /^v\/\d{4}-\d{2}-\d{2}\.[1-9]\d{0,2}\/$/),
        directory: file(manifest.directory),
        buckets: { path: text(buckets.path, /^[a-z0-9]{1,16}\/$/), count, depth, merkleRoot: text(buckets.merkleRoot, SHA) },
        packs: file(manifest.packs),
        retired, attribution,
    };
    if (result.base !== `v/${result.version}/` || result.notAfter <= result.created) fail('Inconsistent manifest');
    return result;
}

const base64 = (value: string) => {
    const clean = value.trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) fail('Invalid base64');
    return Uint8Array.from(atob(clean), char => char.charCodeAt(0));
};

// True when the manifest's named key is pinned and the signature verifies.
export async function verifyManifestSignature(manifest: Uint8Array, signature: Uint8Array, pinned: Readonly<Record<string, string>>) {
    if (signature.length > LIMITS.signatureBytes) return false;
    let keyId: unknown;
    try { keyId = (JSON.parse(decodeUtf8(manifest)) as { keyId?: unknown }).keyId; } catch { return false; }
    const publicKey = typeof keyId === 'string' && Object.hasOwn(pinned, keyId) ? pinned[keyId] : undefined;
    if (!publicKey) return false;
    try {
        const key = await crypto.subtle.importKey('raw', base64(publicKey) as Uint8Array<ArrayBuffer>, { name: 'Ed25519' }, false, ['verify']);
        return await crypto.subtle.verify({ name: 'Ed25519' }, key, base64(decodeUtf8(signature)) as Uint8Array<ArrayBuffer>, manifest as Uint8Array<ArrayBuffer>);
    } catch {
        return false;
    }
}

const sha256Hex = async (data: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)));

export function manifestMatchesClient(manifest: PlaceManifest) {
    return manifest.normalization === PLACE_NORMALIZATION_SHA256;
}

export const directoryPath = (manifest: PlaceManifest) => manifest.base + manifest.directory.path;
export const bucketPath = (manifest: PlaceManifest, index: number) => `${manifest.base}${manifest.buckets.path}${index}.bin.gz`;

export async function readDirectory(manifest: PlaceManifest, data: Uint8Array): Promise<PlaceDirectory> {
    if (data.length !== manifest.directory.bytes || await sha256Hex(data) !== manifest.directory.sha256) fail('Directory does not match the manifest');
    const directory = decodeDirectory(await gunzipBounded(data, LIMITS.decompressedBytes));
    if (directory.firstKeys.length !== manifest.buckets.count) fail('Directory and manifest disagree on the bucket count');
    return directory;
}

export async function readBucket(manifest: PlaceManifest, index: number, data: Uint8Array): Promise<PlaceRow[]> {
    if (data.length > LIMITS.compressedBytes || index >= manifest.buckets.count) fail('Bucket too large or out of range');
    const raw = await gunzipBounded(data, LIMITS.decompressedBytes);
    const proofBytes = 32 * manifest.buckets.depth;
    if (raw.length <= proofBytes) fail('Bucket too short');
    const payload = raw.subarray(0, raw.length - proofBytes);
    if (!await verifyProof(payload, index, raw.subarray(raw.length - proofBytes), fromHex(manifest.buckets.merkleRoot), manifest.buckets.depth)) {
        fail('Bucket proof does not match the manifest');
    }
    return decodeRows(payload, 'bucket');
}
