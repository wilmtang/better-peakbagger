// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type * as GL from 'maplibre-gl';
import { createEngineMap } from '../../src/maps/engine/create-map.ts';
import { createLeafletOverlays, type LeafletOverlayMap, type LeafletOverlayWindow } from '../../src/maps/map-overlay-leaflet.ts';
import { createTerrainOverlays } from '../../src/terrain/terrain-overlays.ts';
import type { OverlayTile } from '../../src/maps/map-overlay-providers.ts';

export type Engine = 'leaflet' | 'maplibre';
export type Scenario = 'retry' | 'equal' | 'mixed' | 'expired' | 'competing' | 'rapid';
export interface Trace {
    local?: boolean;
    targets: Record<string, string>;
    source: 'live' | 'trace' | 'limited' | 'missing';
}

export function allowSlopeRequest(trace:Trace,expected:Set<string>,tile:string,url:string,count:number,options?:RequestInit) {
    return expected.has(tile) && count <= 2 && trace.targets[url] === tile
        && options?.credentials === 'omit' && options.redirect === 'error' && options.referrerPolicy === 'no-referrer'
        && (options.method ?? 'GET') === 'GET' && !options.headers && (options.cache ?? 'default') === 'default';
}
type Grid = {
    on(type:'tileload',handler:(event:{tile:HTMLCanvasElement})=>void):void;
    options?: { pane?: string };
    _tiles: Record<string, {coords: OverlayTile; el: HTMLCanvasElement; current: boolean}>;
};
interface NativeMap extends LeafletOverlayMap {
    eachLayer(fn: (layer: Grid) => void): void;
    invalidateSize(): void;
    setView(center: number[], zoom: number, options: {animate: boolean}): void;
    panBy(offset: number[], options: {duration: number; animate: true}): void;
    once(event: string, fn: () => void): void;
}
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const key = (tile: OverlayTile) => [tile.z, tile.x, tile.y].join('/');
const now = () => performance.now();

// Browser-local instrumentation, installed only in this disposable fixture.
// Keep the actual request options, including cache mode and cancellation.
export async function replay(engine: Engine, run: string, scenario: Scenario, martin: boolean, moves: boolean, trace?: Trace) {
    const original = window.fetch, originalEncode = HTMLCanvasElement.prototype.toBlob;
    const originalDecode = window.createImageBitmap;
    const calls: {tile: string; start: number; headers?: number; status?: number; error?: string}[] = [];
    let limited = false, stopped = false;
    const attempts = new Map<string, number>();
    const expected = new Set<string>();
    const canvases = new Map<HTMLCanvasElement,string>();
    const protocolTiles: [string,ArrayBuffer][] = [];
    const readyOpacity: number[] = [];
    let active = 0, peak = 0, encode = 0, decode = 0, aborted = 0;
    const native = (window as unknown as {mapsPlaceholder: NativeMap}).mapsPlaceholder;
    const leaflet = engine === 'leaflet', host = document.getElementById('map')!;
    host.style.cssText = 'width:459px;height:545px';
    host.hidden = !leaflet;
    native.invalidateSize();
    const container = document.createElement('div');
    container.style.cssText = host.style.cssText;
    if (!leaflet) document.body.append(container);
    const lon = martin ? -120.7212 : -120.6329, lat = martin ? 48.2106 : 48.1494;
    const failures: string[] = [];
    let map: GL.Map | undefined, terrain: ReturnType<typeof createTerrainOverlays> | undefined;
    let grid: Grid | undefined, layers: ReturnType<typeof createLeafletOverlays> | undefined;
    const state = { enabled:true, opacity:100 };
    const results = [];
    performance.clearResourceTimings();
    try {
        window.fetch = async (input, options) => {
            const url = new URL(String(input), location.href);
            if (url.origin === location.origin) return original(input, options);
            const [west,,east,north] = (url.searchParams.get('bbox') ?? '').split(',').map(Number);
            const n = Math.round(40075016.68557849 / (east - west));
            const tile = trace?.local ? trace.targets[url.href] : key({x:Math.round((.5 + west / 40075016.68557849) * n),
                y:Math.round((.5 - north / 40075016.68557849) * n), z:Math.log2(n)});
            const call: typeof calls[number] = {tile, start:now()};
            calls.push(call);
            peak = Math.max(peak, ++active);
            try {
                if (trace) {
                    // Never turn a changed provider, camera or retry loop into new live traffic.
                    const count = (attempts.get(tile) ?? 0) + 1;
                    attempts.set(tile,count);
                    if (limited || stopped || !allowSlopeRequest(trace,expected,tile,url.href,count,options)) {
                        stopped = true;
                        throw new Error('Unexpected slope dispatch');
                    }
                }
                const target = trace?.source === 'live' ? url.href
                    : '/usgs/' + run + '/' + (trace?.source ?? scenario) + '/' + encodeURIComponent(url.href);
                const response = await original(target, options);
                call.headers = now(); call.status = response.status;
                if (response.status === 429) limited = true;
                return response;
            } catch (error) {
                call.error = error instanceof Error ? error.name : 'unknown';
                // A CORS rejection may conceal a 429. Stop the live session
                // before retryTransient or a sibling can dispatch again.
                if (trace?.source === 'live') stopped = true;
                if (options?.signal?.aborted) aborted++;
                throw error;
            } finally { active--; }
        };
        window.createImageBitmap = new Proxy(originalDecode, {async apply(target, receiver, args: Parameters<typeof createImageBitmap>) {
            const start = now();
            try { return await Reflect.apply(target,receiver,args); }
            finally { decode += now() - start; }
        }});
        HTMLCanvasElement.prototype.toBlob = function(callback, ...args) {
            const start = now();
            originalEncode.call(this, blob => { encode += now() - start; callback(blob); }, ...args);
        };
        if (leaflet) {
            native.setView([lat,lon],12,{animate:false});
            layers = createLeafletOverlays({slopeSource:trace?.local ? 'aws' : 'usgs',win:window as unknown as LeafletOverlayWindow, map:native,
                onError: (id,error) => failures.push(id + ' ' + error.message)});
        } else {
            const path = '/maplibre-gl.mjs';
            const maplibre: typeof GL = await import(path);
            map = createEngineMap(maplibre, location.origin + '/maplibre-gl-worker.mjs', {
                container, center:[lon,lat], zoom:11,
                style:{version:8, sources:{}, layers:[{id:'base',type:'background',paint:{'background-color':'#ffffff'}}]},
            });
            map.on('error', event => failures.push(event.error.message));
            await map.once('load');
            terrain = createTerrainOverlays({slopeSource:trace?.local ? 'aws' : 'usgs',map,document,post() {},maplibre:{...maplibre,
                addProtocol(name,handler) {
                    maplibre.addProtocol(name,async (request,controller) => {
                        const result = await handler(request,controller);
                        if (request.url.startsWith('bpb-overlay://slope/') && result.data instanceof ArrayBuffer) {
                            protocolTiles.push([request.url.split('/').slice(-3).join('/'),result.data.slice(0)]);
                        }
                        return result;
                    });
                },
            }});
            map.on('moveend',() => terrain?.refresh());
        }
        const rapid = scenario === 'rapid';
        const retained = new Set<HTMLCanvasElement>();
        let overlappingFrames = 0;
        for (const action of trace ? ['start','jump','return'] : rapid ? ['start','zoom'] : moves ? ['start','jump','return','drag','reverse','zoom','pitch'] : ['start']) {
            if (action === 'pitch' && !map) continue;
            const shift = action === 'jump' || action === 'pitch' ? 6 : action === 'drag' ? 1 : 0;
            const longitude = lon + shift * 360 / 4096;
            const z = action === 'zoom' ? 13 : 12;
            const cx = (longitude + 180) / 360 * 2 ** z, cy = (1 - Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI) * 2 ** (z-1);
            // Weights for an unrotated flat view. Pitched terrain is checked
            // separately at steady state, never scored against this flat mask.
            const areas = new Map<string,number>(), middle = new Set<string>();
            const span = (c:number,i:number,size:number) => Math.min(size/2,(i+1-c)*256) - Math.max(-size/2,(i-c)*256);
            for (let x=Math.floor(cx-459/512);x<=cx+459/512;x++) for (let y=Math.floor(cy-545/512);y<=cy+545/512;y++) {
                const id = key({z,x,y});
                areas.set(id,span(cx,x,459)*span(cy,y,545));
                if (span(cx,x,64)>0 && span(cy,y,64)>0) middle.add(id);
            }
            if (trace) {
                expected.clear();
                for (const id of areas.keys()) expected.add(id);
                attempts.clear();
                performance.clearMarks('usgs');
            }
            const before = calls.length, start = now();
            if (action === 'reverse') {
                const far = lon + 12 * 360 / 4096;
                if (map) map.jumpTo({center:[far,lat]});
                else native.setView([lat,far],12,{animate:false});
                while (!active || calls.length === before) {
                    if (now()-start > 3000) throw new Error('Reversal never reached an in-flight request');
                    await frame();
                }
            }
            if (action === 'start') {
                if (scenario === 'competing') layers?.set('snow',state);
                layers?.set('slope',state);
                if (layers) native.eachLayer(layer => { if (layer.options?.pane === 'bpb-overlay-slope') grid = layer; });
                grid?.on('tileload', ({tile}) => {
                    const opacity = Number(getComputedStyle(tile).opacity);
                    if (tile.parentElement?.matches('.leaflet-tile-container:only-child')) readyOpacity.push(opacity);
                    else if (tile.style.opacity && opacity !== Number(tile.style.opacity)) failures.push('Overrode a zoom transition');
                });
                terrain?.update({revision:1,state:{slope:state,...(scenario === 'competing' ? {snow:state} : {})}});
            } else if (action === 'drag') {
                if (map) await new Promise<void>(resolve => {
                    map!.once('moveend', () => resolve());
                    map!.easeTo({center:[longitude,lat], duration:350, essential:true});
                });
                else await new Promise<void>(resolve => {
                    native.once('moveend', resolve);
                    native.panBy([256,0],{animate:true,duration:.35});
                });
            } else if (map) {
                if (action === 'pitch') {
                    map.addSource('dem',{type:'raster-dem',tileSize:512,encoding:'terrarium',tiles:[location.origin + '/dem/{z}/{x}/{y}'],maxzoom:11});
                    map.setTerrain({source:'dem',exaggeration:1});
                }
                map.jumpTo({center:[longitude,lat],zoom:z-1,pitch:action === 'pitch' ? 40 : 0});
            } else {
                native.setView([lat,longitude],z,{animate:rapid});
            }
            const end = now();
            let center = 0, ninety = 0, complete = 0;
            const readyAt = new Map<string,number>();
            let previous = new Set<string>();
            do {
                await frame();
                const elapsed = now()-start, visible = new Set<string>();
                if (grid) {
                    if (rapid && action === 'zoom') {
                        const old = [...retained].filter(tile => tile.isConnected && !tile.parentElement?.matches(':only-child'));
                        if (old.some(tile => tile.style.opacity && Number(tile.style.opacity) < 1)) overlappingFrames++;
                        for (const tile of old) {
                            const opacity = getComputedStyle(tile).opacity;
                            if (opacity !== '1') throw new Error('Ready slope canvas dimmed during zoom to ' + opacity);
                        }
                    }
                    for (const item of Object.values(grid._tiles)) {
                        if (!item.current || !item.el.isConnected || !item.el.classList.contains('leaflet-tile-loaded')) continue;
                        // Leaflet's internal active bit waits for its fade timer
                        // even when the browser already paints the final pixels.
                        const style = getComputedStyle(item.el);
                        if (style.visibility !== 'visible' || Number(style.opacity) !== 1) continue;
                        visible.add(key(item.coords)); canvases.set(item.el,key(item.coords));
                    }
                } else if (map) {
                    const source = map.getLayersOrder().find(id => id.startsWith('bpb-overlay-slope-'));
                    const manager = source && map.style.tileManagers[source];
                    if (manager) for (const id of manager.getRenderableIds()) visible.add(key(manager.getTileByID(id)!.tileID.canonical));
                }
                if (!trace && (failures.length || elapsed > 12000)) throw new Error(JSON.stringify({engine,action,failures,visible:[...visible],wanted:[...areas.keys()],calls}));
                const ready = (id:string) => visible.has(id) && previous.has(id);
                if (action === 'pitch') {
                    if (visible.size && [...visible].every(ready) && map!.areTilesLoaded() && map!.loaded()) complete = elapsed;
                } else {
                    let pixels = 0;
                    for (const [id,area] of areas) if (ready(id)) {
                        pixels += area;
                        if (trace && !readyAt.has(id)) readyAt.set(id,elapsed);
                    }
                    if (!center && [...middle].every(ready)) center = elapsed;
                    if (!ninety && pixels >= 459*545*.9) ninety = elapsed;
                    if (pixels >= 459*545-.01) complete = elapsed;
                }
                previous = visible;
                if (trace && (limited || stopped || elapsed > 98000)) break;
                if (trace && failures.length) {
                    const failed = (performance.getEntriesByName('usgs','mark') as PerformanceMark[])
                        .filter(mark => mark.detail[0] === 'failed').map(mark => mark.detail[1]);
                    if ([...areas.keys()].every(id => failed.includes(id) || readyAt.has(id))) break;
                }
                if (rapid && action === 'start' && center) break;
            } while (!complete);
            if (rapid && action === 'start') {
                // Start zooming while Leaflet's inline fade is still running.
                for (const canvas of canvases.keys()) if (Number(canvas.style.opacity) < 1) retained.add(canvas);
                continue;
            }
            if (rapid && !overlappingFrames) throw new Error('No zoom overlap during the inline fade');
            if (action === 'reverse' && !aborted) throw new Error('Obsolete transfer survived reversal');
            const marks = performance.getEntriesByName('usgs','mark') as PerformanceMark[];
            results.push({action,center,ninety,complete,move:end-start,visible:[...previous],
                ...(trace && {
                    readyAt:Object.fromEntries(readyAt),
                    missing:[...areas.keys()].filter(id => !readyAt.has(id)),
                    stages:marks.map(mark => {
                        const [stage,ref] = mark.detail as [string,string];
                        return {stage,tile:trace.targets[ref] ?? ref,ms:mark.startTime-start};
                    }),
                    attempts:calls.slice(before).map(c => ({...c,start:c.start-start,headers:c.headers === undefined ? undefined : c.headers-start})),
                }),
                requests:calls.slice(before).map(c => [c.tile, Math.round(c.start-start), c.status, c.headers && Math.round(c.headers-c.start)])});
            if (!complete || limited || stopped || failures.length) break;
            if (!trace) await window.checkSlopePaint(shift === 6 || action === 'zoom', action === 'pitch');
        }
        if (layers && scenario === 'equal') {
            layers.set('slope',{enabled:true,opacity:60});
            await frame();
            await window.checkSlopePaint(false,false,true);
        }
        // Compare after timing to keep synchronous GPU readback out of the trace.
        for (const [id,bytes] of protocolTiles) {
            const bitmap = await originalDecode(new Blob([bytes]));
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            try { canvas.getContext('2d')!.drawImage(bitmap,0,0); }
            finally { bitmap.close(); }
            canvases.set(canvas,id);
        }
        const hashes = await Promise.all([...canvases].map(async ([canvas,id]) => {
            const pixels = canvas.getContext('2d')!.getImageData(0,0,256,256).data;
            const digest = await crypto.subtle.digest('SHA-256',pixels);
            return [id,[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,'0')).join('')] as const;
        }));
        if ((!trace && !canvases.size) || peak > 4) throw new Error('Invalid replay ' + JSON.stringify({peak,count:canvases.size}));
        const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        const body = resources.filter(r => r.name.includes('/usgs/' + run + '/')).reduce((sum,r) => sum+r.responseEnd-r.responseStart,0);
        return {results,overlappingFrames,readyOpacity,encode,decode,body:trace ? undefined : body,peak,aborted,checked:canvases.size,hashes,limited,stopped,failures};
    } finally {
        layers?.dispose(); terrain?.dispose(); map?.remove(); container.remove();
        window.fetch = original; window.createImageBitmap = originalDecode; HTMLCanvasElement.prototype.toBlob = originalEncode;
    }
}
