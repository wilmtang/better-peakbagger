// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { TestContext } from 'node:test';
import { CELL_CARRIERS } from '../../src/maps/cell-coverage.ts';

/** RGBA for a published tile: the carrier's own color wherever `covered`. */
export const cellPixels = (id: string, covered: (x: number, y: number) => boolean = () => true) => {
    const source = CELL_CARRIERS.find(carrier => carrier.id === id)!.source, pixels = new Uint8ClampedArray(256 * 256 * 4);
    for (let i = 0; i < 65536; i++) if (covered(i % 256, i >> 8)) pixels.set([...source, 255], i * 4);
    return pixels;
};
/** The soft-edge palette in the live tiles, read December 29, 2026: solid ink
 *  first, then each step toward clear. Only the ink's own channel brightens. */
export const CELL_EDGES: Record<string, number[][]> = Object.fromEntries(([
    ['att', (value: number) => [0, value, 255], [112, 119, 126, 136, 147, 159, 180, 205, 250, 255]],
    ['tmo', (value: number) => [255, 0, value], [197, 208, 223, 241, 255, 255, 255, 255, 255, 255]],
    ['vzw', () => [255, 0, 0], Array<number>(10).fill(0)],
] as [string, (value: number) => number[], number[]][]).map(([id, color, values]) =>
    [id, values.map((value, i) => [...color(value), [255, 230, 204, 178, 153, 128, 102, 77, 51, 25][i]])]));
export const cellCarrierOf = (url: unknown) => {
    const service = new URL(String(url)).pathname.split('/').find(part => part.endsWith('_LTE_Data'));
    return CELL_CARRIERS.find(carrier => carrier.service === service)?.id;
};
/** Node has no image decoder, so a fixture tile's body is its raw pixels. */
export const cellResponse = (pixels: Uint8ClampedArray) => new Response(new Uint8Array(pixels), { headers: { 'content-type': 'image/png' } });
export function stubCellCanvas(t: TestContext) {
    const host = globalThis as unknown as Record<string, unknown>, before = { createImageBitmap: host.createImageBitmap, OffscreenCanvas: host.OffscreenCanvas };
    host.createImageBitmap = async (blob: Blob) => ({ width: 256, height: 256, close() {}, pixels: new Uint8ClampedArray(await blob.arrayBuffer()) });
    host.OffscreenCanvas = class { getContext() { let pixels = new Uint8ClampedArray(262144); return {
        drawImage(image: { pixels: Uint8ClampedArray<ArrayBuffer> }) { pixels = image.pixels; }, getImageData: () => ({ data: pixels }) }; } };
    t.after(() => { for (const [name, value] of Object.entries(before)) if (value === undefined) Reflect.deleteProperty(host, name); else host[name] = value; });
}
