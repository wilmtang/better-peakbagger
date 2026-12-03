// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Bucket proofs against the manifest's Merkle root (FORMAT.md, "Merkle tree"):
// leaf = SHA-256(0x00 || payload), node = SHA-256(0x01 || left || right).

const sha256 = async (...parts: Uint8Array[]) => {
    const data = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) { data.set(part, offset); offset += part.length; }
    return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
};

const LEAF = Uint8Array.of(0), NODE = Uint8Array.of(1);

export async function verifyProof(payload: Uint8Array, index: number, proof: Uint8Array, root: Uint8Array, depth: number) {
    if (proof.length !== 32 * depth || root.length !== 32 || !Number.isInteger(index) || index < 0 || index >= 2 ** depth) return false;
    let current = await sha256(LEAF, payload);
    for (let level = 0; level < depth; level++) {
        const sibling = proof.subarray(32 * level, 32 * level + 32);
        current = Math.floor(index / 2 ** level) % 2 ? await sha256(NODE, sibling, current) : await sha256(NODE, current, sibling);
    }
    return current.every((byte, position) => byte === root[position]);
}
