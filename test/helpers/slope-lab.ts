// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Development-only comparison. This module is bundled into the isolated
// benchmark fixture, never into the extension.
import { createEngineMap } from '../../src/maps/engine/create-map.ts';
import type * as MapLibre from 'maplibre-gl';
import { createOverlayQueue, createOverlayTiles } from '../../src/maps/map-overlay-tiles.ts';
import { createSlopeTiles } from '../../src/maps/slope-tiles.ts';
import { readSlopeImage } from '../../src/maps/slope-image.ts';
import type { OverlayTile } from '../../src/maps/map-overlay-providers.ts';
import { slopeAt, type SlopeSource, type SlopeField } from '../../src/maps/slope-grid.ts';
import { scoreSlope } from './slope-score.ts';

type Source = SlopeSource | 'usgs';
const queue = createOverlayQueue();
// Bound opt-in live traffic as well as concurrency. These waits are
// included in diagnostics and never used as a release benchmark.
let nextStart = 0;
const liveFetch: typeof fetch = async (input, options) => {
    if (String(input).startsWith('https://')) {
        const now = performance.now(), start = Math.max(now, nextStart);
        nextStart = start + 100;
        if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
        options?.signal?.throwIfAborted();
    }
    return fetch(input, options);
};

export async function sample(tile: OverlayTile, data: number[]) {
    const reference = Float32Array.from(data, n => n ?? NaN);
    if (reference.length !== 258 * 258) throw new Error('Missing reference');
    const base = createOverlayTiles({referenceSlope:true, document, acquire: queue, fetchImpl:liveFetch});
    let baseline: Uint8ClampedArray | undefined;
    try {
        const canvas = await base.draw('slope', tile, base.canvas());
        baseline = canvas.getContext('2d')!.getImageData(0, 0, 256, 256).data;
    } catch (error) {
        if ((error as {code?: string}).code === 'rate-limit') throw error;
    } finally { base.dispose(); }
    const samples = [];
    for (const source of ['mapterhorn', 'aws'] as const) {
        const tiles = createSlopeTiles({source, acquire: queue, read:(patch,signal) => readSlopeImage(patch,signal,liveFetch)});
        try {
            const start = performance.now();
            const result = await tiles.draw(tile, new AbortController().signal);
            if (result.retryAt) throw new Error('Provider cooldown, stop sampling');
            samples.push({source, ms: performance.now() - start, failed: result.missing.length,
                ...scoreSlope(tile, reference, result.field.angles, baseline)});
        } finally { tiles.dispose(); }
    }
    return samples;
}


type Point = {latitude: number; longitude: number};
type RecordTile = {coords: OverlayTile; el: HTMLCanvasElement; current: boolean; active: boolean};
interface Grid {
    _tiles: Record<string, RecordTile>;
    on(type: 'tileunload', fn: (event: {tile: HTMLCanvasElement}) => void): void;
    addTo(map: Native): void;
}
interface Native {
    setView(center: number[], zoom: number, options: {animate: false}): void;
    invalidateSize(): void;
    removeLayer(layer: Grid): void;
}

const key = ({z, x, y}: OverlayTile) => [z, x, y].join('/');
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
function workerLane() {
    let worker: Worker | undefined;
    const stop = () => { worker?.terminate(); worker = undefined; };
    const compute = (tile: OverlayTile, heights: Float32Array, signal: AbortSignal) => new Promise<SlopeField>((resolve, reject) => {
        signal.throwIfAborted();
        worker ??= new Worker('/slope-worker.js');
        const fail = () => { signal.removeEventListener('abort', fail); stop(); reject(new Error('Slope worker stopped')); };
        signal.addEventListener('abort', fail, {once:true});
        worker.onerror = fail;
        worker.onmessage = (event: MessageEvent<SlopeField>) => {
            signal.removeEventListener('abort', fail);
            resolve(event.data);
        };
        worker.postMessage({tile, heights}, [heights.buffer]);
    });
    return {compute, stop};
}

export async function view(source: Source, engine: 'leaflet' | 'maplibre', center: Point, live: boolean, run: string) {
    const native = (window as unknown as {mapsPlaceholder: Native}).mapsPlaceholder;
    const host = document.getElementById('map')!;
    host.style.cssText = 'width:459px;height:545px';
    native.invalidateSize();
    const leaflet = engine === 'leaflet';
    host.hidden = !leaflet;
    const container = document.createElement('div');
    container.style.cssText = 'width:459px;height:545px';
    if (!leaflet) document.body.append(container);
    const lane = workerLane();
    const requests: string[] = [];
    const failed = new Set<string>();
    const fetchImpl: typeof fetch = (url, init) => {
        requests.push(String(url));
        return liveFetch(live ? url : '/tiles/' + run + '/' + source + '/' + encodeURIComponent(String(url)), init);
    };
    const base = createOverlayTiles({referenceSlope:true, document, acquire: queue, fetchImpl});
    const reader = source === 'usgs' ? null : createSlopeTiles({source, acquire:queue,
        read: (patch, signal) => readSlopeImage(patch, signal, fetchImpl), compute: leaflet ? undefined : lane.compute});
    const fields = new Map<string, SlopeField>();
    const failures: string[] = [];
    const renderedFields = new WeakMap<HTMLCanvasElement, SlopeField>();
    const controllers = new Map<HTMLCanvasElement, AbortController>();
    const draw = async (coords: OverlayTile, canvas: HTMLCanvasElement, signal: AbortSignal) => {
        if (!reader) return base.draw('slope', coords, canvas, signal);
        const {field, missing} = await reader.draw(coords, signal);
        signal.throwIfAborted();
        if (missing.length) failures.push(...missing);
        canvas.getContext('2d')!.putImageData(new ImageData(field.colors, 256), 0, 0);
        fields.set(key(coords), field);
        renderedFields.set(canvas, field);
        return canvas;
    };
    let grid: Grid | undefined, map: MapLibre.Map | undefined, gl: typeof MapLibre | undefined;
    const results = [];
    try {
        if (!leaflet) {
            const moduleUrl = '/maplibre-gl.mjs';
            gl = await import(moduleUrl);
            gl!.addProtocol('slope-test', async (request, controller) => {
                const [z,x,y] = request.url.slice('slope-test://'.length).split('/').map(Number);
                const canvas = await draw({z,x,y}, base.canvas(), controller.signal);
                const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
                if (!blob) throw new Error('No PNG');
                const data = await blob.arrayBuffer();
                controller.signal.throwIfAborted();
                return {data};
            });
            map = createEngineMap(gl!, new URL('/maplibre-gl-worker.mjs', location.href).href, {
                container, center:[center.longitude, center.latitude], zoom:11,
                style:{version:8, sources:{}, layers:[{id:'base', type:'background', paint:{'background-color':'#ffffff'}}]},
            });
            map.on('error', event => failures.push(event.error.message));
            await map.once('load');
        }
        for (const [scenario, shift] of [['activation', 0], ['cold', 6], ['return', 0]] as const) {
            const point = {...center, longitude: center.longitude + shift * 360 / 4096};
            const target = [point.longitude, point.latitude] as [number, number];
            if (leaflet && !grid) native.setView([point.latitude, point.longitude], 12, {animate:false});
            const before = requests.length, started = performance.now();
            if (leaflet && !grid) {
                const L = (window as unknown as {L: {GridLayer: {extend(methods: object): new (options: object) => Grid}}}).L;
                const Layer = L.GridLayer.extend({
                    createTile(coords: OverlayTile, done: (error: unknown, canvas: HTMLCanvasElement) => void) {
                        const canvas = base.canvas(), controller = new AbortController();
                        controllers.set(canvas, controller);
                        void draw(coords, canvas, controller.signal).then(() => {
                            if (!controller.signal.aborted) done(null, canvas);
                        }, error => {
                            if (controller.signal.aborted) return;
                            failed.add(key(coords));
                            failures.push(String(error)); done(error, canvas);
                        });
                        return canvas;
                    },
                });
                grid = new Layer({tileSize:256, updateWhenIdle:true, keepBuffer:1, maxNativeZoom:15});
                grid.on('tileunload', ({tile}) => { controllers.get(tile)?.abort(); controllers.delete(tile); });
                grid.addTo(native);
            } else if (grid) native.setView([point.latitude, point.longitude], 12, {animate:false});
            else if (map && !map.getSource('slope')) {
                map.addSource('slope', {type:'raster', tileSize:256, minzoom:8, maxzoom:15, tiles:['slope-test://{z}/{x}/{y}']});
                map.addLayer({id:'slope', type:'raster', source:'slope', paint:{'raster-resampling':'nearest','raster-fade-duration':0}});
            } else map!.jumpTo({center:target});

            const cx = (point.longitude + 180) / 360 * 4096;
            const cy = (1 - Math.asinh(Math.tan(point.latitude * Math.PI / 180)) / Math.PI) * 2048;
            const wanted = new Set<string>();
            for (let x = Math.floor(cx - 459 / 512); x <= cx + 459 / 512; x++) {
                for (let y = Math.floor(cy - 545 / 512); y <= cy + 545 / 512; y++) wanted.add(key({z:12,x,y}));
            }
            const middle = {x:Math.floor(cx), y:Math.floor(cy), z:12};
            let central: number | null = null, rendered: Set<string>;
            do {
                await frame();
                if (grid) rendered = new Set(Object.values(grid._tiles).filter(tile => tile.active && tile.current && tile.el.isConnected).map(tile => key(tile.coords)));
                else {
                    const manager = map!.style.tileManagers.slope;
                    rendered = new Set(manager.getRenderableIds().map(id => key(manager.getTileByID(id)!.tileID.canonical)));
                }
                if (rendered.has(key(middle)) && !failed.has(key(middle)) && central === null) central = performance.now() - started;
                if (performance.now() - started > 45000 || (failures.length && !grid)) break;
                if (grid && failures.length && [...wanted].every(id => failed.has(id) || rendered.has(id))) break;
            } while (![...wanted].every(id => rendered.has(id)) || (map && !map.areTilesLoaded()));
            await frame();
            for (const id of failed) rendered.delete(id);
            const visible = grid && Object.values(grid._tiles).find(item => item.active && item.current && key(item.coords) === key(middle));
            const angle = rendered.has(key(middle)) ? (visible ? renderedFields.get(visible.el) : fields.get(key(middle))) : undefined;
            results.push({scenario, tiles: wanted.size, ready:[...wanted].filter(id => rendered.has(id)).length,
                central, elapsed:performance.now() - started, angle: angle ? slopeAt(middle, angle, point) : null,
                decodedCacheBytes: reader?.stats.used, inputs: requests.length - before, errors: failures.length});
            if (!live) await (window as unknown as {checkSlopePaint: (cold:boolean) => Promise<void>}).checkSlopePaint(shift !== 0);
            if (failures.length) break;
        }
        if (map && !live && reader) {
            // Exercise the terrain texture pass after the flat camera settles.
            // The drape has separate, fixed synthetic height data.
            map.addSource('dem', {type:'raster-dem', tileSize:512, encoding:'terrarium',
                tiles:[location.origin + '/dem/{z}/{x}/{y}'], maxzoom:11});
            map.setTerrain({source:'dem', exaggeration:1});
            // Move into the yellow grid so a stale flat red frame fails.
            const pitched = {...center, longitude:center.longitude + 6 * 360 / 4096};
            map.jumpTo({pitch:40, center:[pitched.longitude, pitched.latitude]});
            const start = performance.now();
            while (!map.areTilesLoaded() || !map.loaded()) {
                if (failures.length || performance.now() - start > 15000) throw new Error('Terrain incomplete ' + failures.join(','));
                await frame();
            }
            await frame();
            const manager = map.style.tileManagers.slope;
            const values = manager.getRenderableIds().flatMap(id => {
                const coords = manager.getTileByID(id)!.tileID.canonical, field = fields.get(key(coords));
                if (!field) return [];
                const value = slopeAt(coords, field, pitched);
                return value === null ? [] : [value];
            });
            if (values.length !== 1 || values[0] < 20 || values[0] >= 30) throw new Error('Unexpected pitched sample ' + values);
            await (window as unknown as {checkSlopePaint: (cold:boolean, pitch:boolean) => Promise<void>}).checkSlopePaint(true,true);
        }
        return results;
    } finally {
        if (grid) native.removeLayer(grid);
        for (const controller of controllers.values()) controller.abort();
        map?.remove(); gl?.removeProtocol('slope-test'); container.remove();
        lane.stop(); reader?.dispose(); base.dispose();
    }
}
