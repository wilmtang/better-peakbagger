// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

type Point = [lon: number, lat: number];

// Download and unzip this pinned public-domain source, then supply its .shp path.
const source = 'https://www2.census.gov/geo/tiger/TIGER2025/STATE/tl_2025_us_state.zip';
const sha256 = '181a2728c6c0ecc94e02ed45d6a6f28871ec8d52191893d5b1fea48ac7d99be7';
assert.equal(process.argv.length, 3, 'Usage: node scripts/generate-us-canada-border.mts tl_2025_us_state.shp');
const bytes = await readFile(process.argv[2]);
assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, 'pinned Census input');

// Every polygon record holds a part-start table, then its points as doubles.
const rings: Point[][] = [];
for (let record = 100; record < bytes.length;) {
    const content = record + 8;
    assert.equal(bytes.readInt32LE(content), 5, 'polygon record');
    const partCount = bytes.readInt32LE(content + 36);
    const starts = Array.from({ length: partCount }, (_, part) => bytes.readInt32LE(content + 44 + 4 * part));
    const points = content + 44 + 4 * partCount;
    [...starts, bytes.readInt32LE(content + 40)].reduce((start, end) => {
        rings.push(Array.from({ length: end - start }, (_, index) => [
            bytes.readDoubleLE(points + 16 * (start + index)),
            bytes.readDoubleLE(points + 16 * (start + index) + 8),
        ]));
        return end;
    });
    record = content + bytes.readInt32BE(record + 4) * 2;
}

// Neighbouring states share their edges in opposite directions. Dropping those
// pairs leaves the outline of the country.
const outline = new Map<string, Map<string, Point>>();
for (const ring of rings) {
    for (let index = 1; index < ring.length; index++) {
        const from = ring[index - 1].join(), to = ring[index].join();
        if (from === to) continue;
        if (outline.get(to)?.delete(from)) continue;
        if (!outline.has(from)) outline.set(from, new Map());
        outline.get(from)!.set(to, ring[index]);
    }
}
const outlines: Point[][] = [];
for (const start of outline.keys()) {
    const chain: Point[] = [];
    for (let at = start; outline.get(at)?.size;) {
        const [[to, point]] = outline.get(at)!;
        outline.get(at)!.delete(to);
        chain.push(point);
        at = to;
    }
    outlines.push(chain);
}
outlines.sort((left, right) => right.length - left.length);
const [contiguous, alaska] = outlines;

const nearest = (chain: Point[], [lon, lat]: Point): number => chain.reduce((best, point, index) =>
    Math.hypot(point[0] - lon, point[1] - lat) < Math.hypot(chain[best][0] - lon, chain[best][1] - lat) ? index : best, 0);
const length = (chain: Point[]): number => chain.reduce((sum, point, index) =>
    index ? sum + Math.hypot(point[0] - chain[index - 1][0], point[1] - chain[index - 1][1]) : 0, 0);
// The land border is always the shorter way round; the other way is the coast.
const between = (chain: Point[], from: Point, to: Point): Point[] => {
    const start = nearest(chain, from);
    const rotated = [...chain.slice(start), ...chain.slice(0, start)];
    const end = nearest(rotated, to);
    const ways = [rotated.slice(0, end + 1), [rotated[0], ...rotated.slice(end).reverse()]];
    return length(ways[0]) < length(ways[1]) ? ways[0] : ways[1];
};
// Douglas–Peucker, with longitude scaled so the tolerance is a ground distance.
const simplify = (chain: Point[], tolerance: number): Point[] => {
    if (chain.length < 3) return chain;
    const [a, b] = [chain[0], chain.at(-1)!];
    const scale = Math.cos(a[1] * Math.PI / 180);
    const dx = (b[0] - a[0]) * scale, dy = b[1] - a[1], squared = dx * dx + dy * dy;
    let worst = 0, at = 0;
    chain.forEach((point, index) => {
        const px = (point[0] - a[0]) * scale, py = point[1] - a[1];
        const along = squared ? Math.max(0, Math.min(1, (px * dx + py * dy) / squared)) : 0;
        const distance = Math.hypot(px - along * dx, py - along * dy);
        if (distance > worst) [worst, at] = [distance, index];
    });
    if (worst <= tolerance) return [a, b];
    return [...simplify(chain.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(chain.slice(at), tolerance)];
};
const rounded = (chain: Point[]): Point[] => chain.map(([lon, lat]) => [Number(lon.toFixed(4)), Number(lat.toFixed(4))]);

// About 100 m where the clocks differ along mountains, about 450 m along the
// rivers and lakes east of Lake of the Woods.
const lakeOfTheWoods: Point = [-95.1534, 49.3844];
const west = between(contiguous, [-124.75, 48.5], lakeOfTheWoods);
const east = between(contiguous, lakeOfTheWoods, [-66.9, 44.5]);
const border = {
    contiguous: rounded([...simplify(west, 0.001).slice(0, -1), ...simplify(east, 0.004)]),
    alaska: rounded(simplify(between(alaska, [-132.7, 54.6], [-141, 69.7]), 0.001)),
};
assert.ok(border.contiguous.length > 300 && border.alaska.length > 100, 'both borders were found');
await writeFile(new URL('../src/time/us-canada-border.json', import.meta.url), JSON.stringify({
    source,
    sha256,
    license: 'Public domain: US Census Bureau TIGER/Line',
    purpose: 'Choosing a clock near the border only; never a legal boundary.',
    ...border,
}) + '\n');
console.log(`Border points: ${border.contiguous.length} contiguous, ${border.alaska.length} Alaska`);
