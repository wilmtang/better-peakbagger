// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Turns geo-tz's exact time zone boundaries (about 30 MB) into the 1 MB of
// borders the extension ships. geo-tz cuts every zone into tiles. This traces
// the lines with a different zone on each side, joins them across tiles and
// simplifies them. See docs/mountain-local-time.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeNumber, type TimeZoneBorders } from '../src/time/time-zone-codec.ts';

type Point = readonly [x: number, y: number];
type Box = readonly [west: number, south: number, east: number, north: number];
type Quadrant = 'a' | 'b' | 'c' | 'd';
type TileTree = readonly number[] | { readonly pos: number; readonly len: number } | { readonly [key in Quadrant]?: TileTree };

interface Shape {
    readonly zone: number;
    readonly rings: readonly (readonly Point[])[];
}

type ZoneAt = (x: number, y: number) => number;

interface Tile {
    readonly box: Box;
    readonly shapes: Shape[];
}

// `left` and `right` are a zone's position in the list plus one, or 0 at sea.
interface Border {
    readonly left: number;
    readonly right: number;
    readonly points: readonly Point[];
}

interface BoundaryFeature {
    readonly properties: { readonly tzid: string };
    readonly geometry:
        | { readonly type: 'Polygon'; readonly coordinates: Point[][] }
        | { readonly type: 'MultiPolygon'; readonly coordinates: Point[][][] };
}

const TOLERANCE_DEG = 0.0009; // 100 m
const TILE_TOLERANCE_DEG = 0.00005; // 5 m, before the pieces are joined
const GRID_STEP_DEG = 0.0005;
const SNAP_DEG = 0.000002; // geo-tz rounds to 0.000001
const WELD_DEG = 0.0002; // 20 m
const LONGEST_GAP_DEG = 0.5; // 55 km; only two in Antarctica pass 10 km
const WORLD: Box = [-179.9999, -89.9999, 179.9999, 89.9999];

const packageRoot = fileURLToPath(new URL('../node_modules/geo-tz/', import.meta.url));

const micro = (value: number): number => Math.round(value * 1e6) / 1e6;
const keyOf = (point: Point): string => `${point[0]},${point[1]}`;

const quadrantsOf = ([west, south, east, north]: Box): Record<Quadrant, Box> => {
    const middleX = (west + east) / 2, middleY = (south + north) / 2;
    return {
        a: [middleX, middleY, east, north], b: [west, middleY, middleX, north],
        c: [west, south, middleX, middleY], d: [middleX, south, east, middleY],
    };
};

const ringArea = (ring: readonly Point[]): number => {
    let sum = 0;
    for (let index = 1; index < ring.length; index++) {
        sum += ring[index - 1][0] * ring[index][1] - ring[index][0] * ring[index - 1][1];
    }
    return Math.abs(sum / 2);
};

// Tests a point against the few lines at its height instead of all of them.
function zoneFinder({ box, shapes }: Tile): ZoneAt {
    const lines = shapes.flatMap((shape, number) => shape.rings.flatMap(ring =>
        ring.slice(1).map((b, index): [number, Point, Point] => [number, ring[index], b])));
    const count = Math.ceil(lines.length / 4) + 1;
    const rowOf = (y: number) => Math.max(0, Math.min(count - 1, Math.floor((y - box[1]) / (box[3] - box[1]) * count)));
    const rows = Array.from({ length: count }, (): [shape: number, a: Point, b: Point][] => []);
    for (const line of lines) {
        const ends = [line[1][1], line[2][1]].map(rowOf);
        for (let row = Math.min(...ends); row <= Math.max(...ends); row++) rows[row].push(line);
    }
    return (x, y) => {
        const inside = new Set<number>();
        for (const [shape, a, b] of rows[rowOf(y)]) {
            if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) {
                if (!inside.delete(shape)) inside.add(shape);
            }
        }
        return inside.size ? shapes[Math.min(...inside)].zone + 1 : 0;
    };
}

async function readTiles() {
    const packageRequire = createRequire(path.join(packageRoot, 'package.json'));
    const geobuf = packageRequire('geobuf') as { decode(pbf: unknown): { features: BoundaryFeature[] } };
    const Pbf = packageRequire('pbf') as new (data: Uint8Array) => unknown;
    const index = JSON.parse(await readFile(path.join(packageRoot, 'data/timezones.geojson.index.json'), 'utf8')) as {
        timezones: string[]; lookup: TileTree;
    };
    const data = await readFile(path.join(packageRoot, 'data/timezones.geojson.geo.dat'));
    const zones = index.timezones, areas = zones.map(() => 0);
    const tiles = new Map<TileTree, Tile>();

    const visit = (tree: TileTree, box: Box): void => {
        let shapes: Shape[];
        if (Array.isArray(tree)) {
            const [west, south, east, north] = box.map(micro);
            const outline: Point[] = [[west, south], [west, north], [east, north], [east, south], [west, south]];
            shapes = (tree as readonly number[]).map(zone => ({ zone, rings: [outline] }));
        } else if ('pos' in tree) {
            shapes = geobuf.decode(new Pbf(data.subarray(tree.pos, tree.pos + tree.len))).features.flatMap(({ properties, geometry }) => {
                const zone = zones.indexOf(properties.tzid);
                assert.ok(zone >= 0, `geo-tz lists ${properties.tzid}`);
                const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
                return polygons.map(rings => ({ zone, rings }));
            });
        } else {
            const quadrants = quadrantsOf(box);
            for (const [quadrant, child] of Object.entries(tree) as [Quadrant, TileTree][]) visit(child, quadrants[quadrant]);
            return;
        }
        for (const { zone, rings } of shapes) rings.forEach((ring, hole) => { areas[zone] += (hole ? -1 : 1) * ringArea(ring); });
        tiles.set(tree, { box, shapes });
    };
    visit(index.lookup, WORLD);
    // Where two zones claim the same land, the smaller claim wins. The only
    // large case is Xinjiang, which reads Asia/Urumqi rather than Asia/Shanghai.
    for (const { shapes } of tiles.values()) shapes.sort((left, right) => areas[left.zone] - areas[right.zone]);

    // Neighbouring questions mostly concern the same few tiles.
    const finders = new Map<Tile, ZoneAt>();
    const zoneAt: ZoneAt = (x, y) => {
        if (x < WORLD[0] || x > WORLD[2] || y < WORLD[1] || y > WORLD[3]) return 0;
        let tree: TileTree | undefined = index.lookup, box = WORLD;
        while (tree && !tiles.has(tree)) {
            const [middleX, middleY] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
            const quadrant: Quadrant = y >= middleY ? x >= middleX ? 'a' : 'b' : x < middleX ? 'c' : 'd';
            box = quadrantsOf(box)[quadrant];
            tree = (tree as { readonly [key in Quadrant]?: TileTree })[quadrant];
        }
        if (!tree) return 0;
        const tile = tiles.get(tree)!;
        if (!finders.has(tile)) {
            if (finders.size > 200) finders.clear();
            finders.set(tile, zoneFinder(tile));
        }
        return finders.get(tile)!(x, y);
    };
    return { zones, tiles: [...tiles.values()], zoneAt };
}

// The border between two points, or null when both sides are the same zone.
function borderBetween(a: Point, b: Point, aside: number, zoneAt: ZoneAt): Border | null {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const offsetX = -(b[1] - a[1]) / length * aside, offsetY = (b[0] - a[0]) / length * aside;
    const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
    const left = zoneAt(x + offsetX, y + offsetY), right = zoneAt(x - offsetX, y - offsetY);
    return left === right ? null : { left, right, points: [a, b] };
}

// Joins borders end to end wherever exactly two meet, and leaves junctions.
function join(borders: readonly Border[], isJunction: (point: Point) => boolean = () => false): Border[] {
    const at = new Map<string, number[]>();
    borders.forEach(({ points }, index) => {
        for (const end of [points[0], points.at(-1)!]) {
            const key = keyOf(end);
            if (at.has(key)) at.get(key)!.push(index); else at.set(key, [index]);
        }
    });
    const passesThrough = (point: Point) => at.get(keyOf(point))!.length === 2 && !isJunction(point);
    const used = new Uint8Array(borders.length);
    const from = (border: Border, start: Point): Border => keyOf(border.points[0]) === keyOf(start) ? border
        : { left: border.right, right: border.left, points: [...border.points].reverse() };
    const follow = (index: number, start: Point): Border => {
        let border = from(borders[index], start);
        const { left, right } = border;
        const points = [start];
        for (used[index] = 1; ;) {
            for (let next = 1; next < border.points.length; next++) points.push(border.points[next]);
            const end = points.at(-1)!;
            const onward = passesThrough(end) ? at.get(keyOf(end))!.find(other => !used[other]) : undefined;
            if (onward === undefined) return { left, right, points };
            border = from(borders[onward], end);
            used[onward] = 1;
        }
    };
    const joined: Border[] = [];
    for (const loops of [false, true]) {
        borders.forEach(({ points }, index) => {
            const start = [points[0], points.at(-1)!].find(end => loops || !passesThrough(end));
            if (!used[index] && start) joined.push(follow(index, start));
        });
    }
    return joined;
}

// Douglas–Peucker, with longitude scaled so the tolerance is a ground distance.
function simplify(border: Border, tolerance: number): Border {
    const { points } = border;
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const spans: [number, number][] = [[0, points.length - 1]];
    while (spans.length) {
        const [start, end] = spans.pop()!;
        const [ax, ay] = points[start], [bx, by] = points[end];
        // At a pole the scale would be zero and hide every step of longitude.
        const scale = Math.max(0.05, Math.cos(ay * Math.PI / 180), Math.cos(by * Math.PI / 180));
        const dx = (bx - ax) * scale, dy = by - ay, squared = dx * dx + dy * dy;
        let worst = tolerance, at = 0;
        for (let index = start + 1; index < end; index++) {
            const px = (points[index][0] - ax) * scale, py = points[index][1] - ay;
            const along = squared ? Math.max(0, Math.min(1, (px * dx + py * dy) / squared)) : 0;
            const distance = Math.hypot(px - along * dx, py - along * dy);
            if (distance > worst) [worst, at] = [distance, index];
        }
        if (!at) continue;
        keep[at] = 1;
        spans.push([start, at], [at, end]);
    }
    return { ...border, points: points.filter((_, index) => keep[index]) };
}

function traceBorders({ tiles, zoneAt }: Awaited<ReturnType<typeof readTiles>>): Border[] {
    // Lines along a tile's edge are nearly all cuts through one zone, but a real
    // border can follow one. Tiles differ in size, so gather every point on each
    // cut, then compare the tiles on both sides between neighbouring points.
    const cuts = [new Map<number, Set<number>>(), new Map<number, Set<number>>()];
    const pieces: Border[] = [];
    for (const tile of tiles) {
        const { box, shapes } = tile, zoneInTile = zoneFinder(tile);
        const sides = box.map(micro);
        const sideNear = (value: number, axis: number) =>
            [sides[axis], sides[axis + 2]].find(side => Math.abs(value - side) <= SNAP_DEG);
        const onCut = (point: Point) => [0, 1].some(axis => point[axis] === sides[axis] || point[axis] === sides[axis + 2]);
        const lines: Border[] = [];
        const seen = new Set<string>();
        for (const ring of shapes.flatMap(shape => shape.rings)) {
            const points = ring.map(([x, y]): Point => [sideNear(x, 0) ?? micro(x), sideNear(y, 1) ?? micro(y)]);
            points.forEach((b, index) => {
                for (const axis of [0, 1]) {
                    if (b[axis] !== sides[axis] && b[axis] !== sides[axis + 2]) continue;
                    if (!cuts[axis].has(b[axis])) cuts[axis].set(b[axis], new Set());
                    cuts[axis].get(b[axis])!.add(b[1 - axis]);
                }
                if (!index) return;
                const a = points[index - 1], from = keyOf(a), to = keyOf(b);
                if (from === to || seen.has(`${from} ${to}`) || seen.has(`${to} ${from}`)) return;
                seen.add(`${from} ${to}`);
                if ([0, 1].some(axis => a[axis] === b[axis] && (a[axis] === sides[axis] || a[axis] === sides[axis + 2]))) return;
                const line = borderBetween(a, b, 1e-7, zoneInTile);
                if (line) lines.push(line);
            });
        }
        for (const piece of join(lines, onCut)) pieces.push(simplify(piece, TILE_TOLERANCE_DEG));
    }

    // Two tiles can round the place where a border crosses their cut differently.
    const welded = cuts.map(lines => new Map([...lines].map(([line, points]) => {
        let last = -Infinity;
        return [line, new Map([...points].sort((left, right) => left - right)
            .map(point => [point, last = point - last <= WELD_DEG ? last : point]))];
    })));
    const weld = ([x, y]: Point): Point => [welded[1].get(y)?.get(x) ?? x, welded[0].get(x)?.get(y) ?? y];
    const all = pieces.map(({ left, right, points }): Border =>
        ({ left, right, points: [weld(points[0]), ...points.slice(1, -1), weld(points.at(-1)!)] }));
    welded.forEach((lines, axis) => {
        for (const [line, points] of lines) {
            const along = [...new Set(points.values())];
            for (let index = 1; index < along.length; index++) {
                const [a, b] = [along[index - 1], along[index]].map((at): Point => axis ? [at, line] : [line, at]);
                const border = borderBetween(a, b, 2 * SNAP_DEG, zoneAt);
                if (border) all.push(border);
            }
        }
    });
    return join(all.filter(({ points }) => points.length > 2 || keyOf(points[0]) !== keyOf(points[1])));
}

// Going round any point where borders meet, each zone is entered as often as it
// is left. Returns the points where that fails, with what is left over.
function looseEnds(borders: readonly Border[]): { point: Point; entered: number; left: number }[] {
    const ends = new Map<string, { point: Point; balance: Map<number, number> }>();
    const count = (point: Point, zone: number, change: number) => {
        const key = keyOf(point);
        if (!ends.has(key)) ends.set(key, { point, balance: new Map() });
        const { balance } = ends.get(key)!;
        balance.set(zone, (balance.get(zone) ?? 0) + change);
    };
    for (const { left, right, points } of borders) {
        count(points[0], left, 1); count(points[0], right, -1);
        count(points.at(-1)!, right, 1); count(points.at(-1)!, left, -1);
    }
    return [...ends.values()].flatMap(({ point, balance }) => {
        const over = [...balance].filter(([, change]) => change);
        if (!over.length) return [];
        const entered = over.find(([, change]) => change === 1), left = over.find(([, change]) => change === -1);
        assert.ok(over.length === 2 && entered && left, `a time zone border breaks at ${point.join(', ')}`);
        return [{ point, entered: entered[0], left: left[0] }];
    });
}

// Zones that should share a line sometimes have different points along it, so
// the border swaps from one to the other between points. Bridge each such gap.
function closeGaps(borders: readonly Border[]): Border[] {
    const open = new Set(looseEnds(borders));
    const pairs = [...open].flatMap(from => [...open]
        .filter(to => from.entered < from.left && to.entered === from.left && to.left === from.entered)
        .map(to => {
            const scale = Math.cos(from.point[1] * Math.PI / 180);
            return { from, to, gap: Math.hypot((from.point[0] - to.point[0]) * scale, from.point[1] - to.point[1]) };
        })).sort((left, right) => left.gap - right.gap);
    const bridges: Border[] = [];
    for (const { from, to, gap } of pairs) {
        if (gap > LONGEST_GAP_DEG || !open.has(from) || !open.has(to)) continue;
        open.delete(from); open.delete(to);
        bridges.push({ left: from.left, right: from.entered, points: [from.point, to.point] });
    }
    return join([...borders, ...bridges]);
}

export async function compactTimeZones(): Promise<TimeZoneBorders> {
    const source = await readTiles();
    const compact = closeGaps(traceBorders(source)).map(border => {
        const { left, right, points } = simplify(border, TOLERANCE_DEG);
        return { left, right, points: points.map(([x, y]): Point =>
            [Math.round((x + 180) / GRID_STEP_DEG), Math.round((y + 90) / GRID_STEP_DEG)]) };
    });
    // A gap would let a lookup slip through to a zone far to the east.
    assert.deepEqual(looseEnds(compact), [], 'every time zone border is closed');
    let borders = '', points = '';
    for (const border of compact) {
        const [start] = border.points;
        let [x, y] = start, steps = '';
        for (const [nextX, nextY] of border.points) {
            if (nextX === x && nextY === y) continue;
            steps += encodeNumber(nextX - x) + encodeNumber(nextY - y);
            x = nextX; y = nextY;
        }
        const xs = border.points.map(point => point[0]), ys = border.points.map(point => point[1]);
        borders += [border.left, border.right, ...start, Math.min(...ys), Math.max(...ys), Math.max(...xs), steps.length]
            .map(encodeNumber).join('');
        points += steps;
    }
    return { step: GRID_STEP_DEG, zones: source.zones, borders, points };
}

/** The classic script that publishes the borders. Cached until geo-tz or this code changes. */
export async function timeZoneScript(): Promise<string> {
    const packageJson = path.join(packageRoot, 'package.json');
    const key = createHash('sha256');
    for (const source of [packageJson, fileURLToPath(import.meta.url), fileURLToPath(new URL('../src/time/time-zone-codec.ts', import.meta.url))]) {
        key.update(await readFile(source));
    }
    const cacheDir = fileURLToPath(new URL('../node_modules/.cache/better-peakbagger/', import.meta.url));
    const cached = path.join(cacheDir, `time-zones-${key.digest('hex').slice(0, 16)}.js`);
    try {
        return await readFile(cached, 'utf8');
    } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const { version } = JSON.parse(await readFile(packageJson, 'utf8')) as { version: string };
    const script = `/* Time zone borders simplified from geo-tz ${version} and timezone-boundary-builder.\n`
        + ' * Contains information from OpenStreetMap, © OpenStreetMap contributors, made available\n'
        + ' * under the Open Database License: https://opendatacommons.org/licenses/odbl/1-0/ */\n'
        + `globalThis.BPBTimeZones = Object.freeze(${JSON.stringify(await compactTimeZones())});\n`;
    await mkdir(cacheDir, { recursive: true });
    const pending = `${cached}.${process.pid}`;
    await writeFile(pending, script);
    await rename(pending, cached);
    return script;
}
