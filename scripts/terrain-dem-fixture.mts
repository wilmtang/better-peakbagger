// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// @ts-expect-error playwright-core/lib/coreBundle ships no type declarations.
import { utils } from 'playwright-core/lib/coreBundle';

export interface DemPixels {
    width: number;
    height: number;
    data: Buffer;
}

const encodeWebp = utils.encodeWebp as (
    image: DemPixels,
    options?: { quality?: number; lossless?: boolean },
) => Buffer;

export const DEM_FIXTURE_CONTENT_TYPE = 'image/webp';
const SIZE = 512;
const RIDGE_MERCATOR = 5.7e-5;

// Sample one continuous synthetic range in global Mercator space, keeping the
// same terrain across adjacent tiles and levels. Terrarium RGB bytes encode
// elevation, so lossy image compression would change the geometry itself.
export function syntheticDemPixels(z: number, x: number, y: number): DemPixels {
    const data = Buffer.alloc(SIZE * SIZE * 4), dimension = 2 ** z;
    for (let row = 0; row < SIZE; row++) {
        const my = (y + (row + 0.5) / SIZE) / dimension;
        for (let column = 0; column < SIZE; column++) {
            const mx = (x + (column + 0.5) / SIZE) / dimension;
            const fine = Math.sin(2 * Math.PI * mx / RIDGE_MERCATOR) * Math.cos(2 * Math.PI * my / RIDGE_MERCATOR);
            const coarse = Math.sin(2 * Math.PI * mx / (8 * RIDGE_MERCATOR)) * Math.cos(2 * Math.PI * my / (8 * RIDGE_MERCATOR));
            const value = 300 + 1300 * (1 + 0.75 * fine + 0.25 * coarse) + 32768;
            const whole = Math.floor(value), offset = (row * SIZE + column) * 4;
            data[offset] = (whole >> 8) & 0xff;
            data[offset + 1] = whole & 0xff;
            data[offset + 2] = Math.min(255, Math.floor((value - whole) * 256));
            data[offset + 3] = 255;
        }
    }
    return { width: SIZE, height: SIZE, data };
}

export const syntheticDemWebp = (z: number, x: number, y: number): Buffer =>
    encodeWebp(syntheticDemPixels(z, x, y), { lossless: true });

// Flat 500 m ground with one straight east-west wall, which hides points just
// north of it from a tilted camera to the south.
export function wallDemWebp(z: number, x: number, y: number, wall: { south: number; north: number; heightM: number }): Buffer {
    const data = Buffer.alloc(SIZE * SIZE * 4);
    for (let row = 0; row < SIZE; row++) {
        const mercator = Math.PI * (1 - 2 * (y + (row + 0.5) / SIZE) / 2 ** z);
        const latitude = Math.atan(Math.sinh(mercator)) * 180 / Math.PI;
        const value = 32768 + (latitude > wall.south && latitude < wall.north ? wall.heightM : 500);
        for (let column = 0; column < SIZE; column++) {
            data.set([value >> 8, value & 0xff, 0, 255], (row * SIZE + column) * 4);
        }
    }
    return encodeWebp({ width: SIZE, height: SIZE, data }, { lossless: true });
}

// A cone on flat 500 m ground, rising at 45 degrees to one summit. A point a
// few dozen meters down its north side is hidden from a tilted camera to the south.
export function coneDemWebp(z: number, x: number, y: number, summit: { lat: number; lon: number; heightM: number }): Buffer {
    const data = Buffer.alloc(SIZE * SIZE * 4), metersPerDegree = 111320, stretch = Math.cos(summit.lat * Math.PI / 180);
    for (let row = 0; row < SIZE; row++) {
        const mercator = Math.PI * (1 - 2 * (y + (row + 0.5) / SIZE) / 2 ** z);
        const north = (Math.atan(Math.sinh(mercator)) * 180 / Math.PI - summit.lat) * metersPerDegree;
        for (let column = 0; column < SIZE; column++) {
            const east = ((x + (column + 0.5) / SIZE) / 2 ** z * 360 - 180 - summit.lon) * metersPerDegree * stretch;
            const value = 32768 + 500 + Math.max(0, summit.heightM - Math.hypot(east, north)), whole = Math.floor(value);
            data.set([whole >> 8, whole & 0xff, Math.floor((value - whole) * 256), 255], (row * SIZE + column) * 4);
        }
    }
    return encodeWebp({ width: SIZE, height: SIZE, data }, { lossless: true });
}
