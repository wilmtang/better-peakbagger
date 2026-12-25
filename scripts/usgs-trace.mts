// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import type { CDPSession, Page } from 'playwright';
import { overlayTileUrl } from '../src/maps/map-overlay-providers.ts';
import type { replay, Trace } from '../test/helpers/usgs-replay.ts';

// Pin the exact serialized cache keys (including query order) before opening a
// live connection. The two fixed 3x3 grids are the entire allowed request set.
export function slopeTargets() {
    const targets: Record<string,string> = {};
    for (const x of [674,675,676,680,681,682]) for (const y of [1420,1421,1422]) {
        targets[overlayTileUrl('slope',{z:12,x,y})] = [12,x,y].join('/');
    }
    assert.equal(createHash('sha256').update(JSON.stringify(Object.keys(targets))).digest('hex'),
        'c5f0994537af16e76cf97736074e3d69e6b8c5bf9206d79fb306541d951d790d', 'USGS export URL changed');
    return targets;
}

// Pin the exact AWS bucket and XYZ path independently of the renderer.
export function terrainTargets() {
    const targets: Record<string,string> = {};
    for (const tile of Object.values(slopeTargets())) {
        targets['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + tile + '.png'] = tile;
    }
    return targets;
}

// Fetch-to-header waits at the two measured centers, keyed by position
// (north to south, west to east). Do not replay queue delays a second time.
export function replayDelay(x:number,y:number) {
    const east = x >= 680;
    const grid = east ? [[2402,169,3555],[3676,194,3819],[3610,2372,159]]
        : [[141,3525,3438],[209,206,4234],[3970,148,142]];
    const delay = grid[y-1420]?.[x-(east ? 680 : 674)];
    assert.ok(delay,'Tile outside the measured slope grids');
    return delay;
}

// Instrument only the in-memory test bundle. Fail on source drift rather
// than silently attributing queue time to the provider or losing a stage.
export function markSlopeStages(source:string) {
    for (const [after,stage,ref] of [
        ['const key = tileKey(coordinates), outcome: TileOutcome = { state: \'pending\' };','demand','key'],
        ['release = await acquire(controller.signal);','permit','key'],
        ['const image = await deadline.run(createImageBitmap','read','url'],
        ['if (image.width > 1024','decoded','url'],
        ['output.drawImage(working, 0, 0);','canvas','key'],
        ['outcome.state = \'failed\';','failed','key'],
    ]) {
        assert.equal(source.split(after).length,2,'Missing or ambiguous loader stage ' + stage);
        const mark = `if (id === 'slope') performance.mark('usgs',{detail:['${stage}',${ref}]});\n`;
        source = source.replace(after,after.endsWith(';') ? after + mark : mark + after);
    }
    return source;
}

export async function traceBundle() {
    return (await build({entryPoints:['test/helpers/usgs-replay.ts'],bundle:true,format:'iife',globalName:'usgsReplay',
        write:false,plugins:[{name:'usgs-trace',setup(builder) {
            builder.onLoad({filter:/\/map-overlay-tiles\.ts$/},async args => ({
                contents:markSlopeStages(await readFile(args.path,'utf8')),loader:'ts',
            }));
        }}]})).outputFiles[0].text;
}

interface Transfer {
    tile:string; cached?:boolean; disk?:boolean; status?:number; wire?:number; encodedBytes?:number;
    waitMs?:number; age?:string; edge?:string; freshness?:string; protocol?:string; error?:string;
}

export function cacheSource(row:Transfer) {
    // The browser can replay a stored X-Cache: Miss with zero network bytes.
    if (row.wire === 304) return 'revalidated';
    if (row.disk) return 'disk';
    if (row.cached) return 'browser';
    if (row.wire === undefined && !row.encodedBytes) return 'unknown';
    if (/^Hit from cloudfront$/i.test(row.edge ?? '')) return 'edge-hit';
    if (/^Miss from cloudfront$/i.test(row.edge ?? '')) return 'edge-miss';
    return 'network';
}

// Passive CDP observation only. Playwright routing disables HTTP caching.
export async function observeSlope(page:Page, trace:Trace) {
    const session:CDPSession = await page.context().newCDPSession(page);
    const rows = new Map<string,Transfer>();
    session.on('Network.requestWillBeSent',({requestId,request}) => {
        const prefix = new URL('/usgs/shared/' + trace.source + '/',page.url()).href;
        const tile = trace.targets[request.url.startsWith(prefix) ? decodeURIComponent(request.url.slice(prefix.length)) : request.url];
        if (tile) rows.set(requestId,{tile});
    });
    session.on('Network.requestServedFromCache',({requestId}) => {
        const row = rows.get(requestId);
        if (row) row.cached = true;
    });
    session.on('Network.responseReceivedExtraInfo',({requestId,statusCode}) => {
        const row = rows.get(requestId);
        if (row) row.wire = statusCode;
    });
    session.on('Network.responseReceived',({requestId,response}) => {
        const row = rows.get(requestId);
        if (!row) return;
        const headers = new Map(Object.entries(response.headers).map(([name,value])=>[name.toLowerCase(),value]));
        const timing = response.timing;
        row.disk = response.fromDiskCache;
        row.status = response.status;
        row.protocol = response.protocol;
        row.age = headers.get('age') ?? undefined;
        row.freshness = headers.get('cache-control') ?? undefined;
        row.edge = headers.get('x-cache') ?? undefined;
        if (timing && timing.sendEnd >= 0 && timing.receiveHeadersStart >= timing.sendEnd)
            row.waitMs = timing.receiveHeadersStart - timing.sendEnd;
    });
    session.on('Network.loadingFinished',({requestId,encodedDataLength}) => {
        const row = rows.get(requestId);
        if (row) row.encodedBytes = encodedDataLength;
    });
    session.on('Network.loadingFailed',({requestId,errorText}) => {
        const row = rows.get(requestId);
        if (row) row.error = errorText;
    });
    await session.send('Network.enable');
    return async () => {
        await session.detach();
        return [...rows.values()].map(row => {
            const source = cacheSource(row);
            if (source === 'disk' || source === 'browser') delete row.waitMs;
            return {...row,source};
        });
    };
}

export function checkTrace(data:Awaited<ReturnType<typeof replay>>, trace:Trace) {
    assert.equal(data.stopped,false,'Trace stopped on an unexpected request or an unreadable live response');
    if (trace.source === 'limited' || trace.source === 'missing') {
        assert.equal(data.results.length,1);
        assert.equal(data.limited,trace.source === 'limited');
        assert.ok(data.results[0].missing?.length && !data.results[0].complete);
        assert.ok(data.results[0].attempts?.some(item => item.status === (data.limited ? 429 : 404)));
        if (data.limited) assert.ok(data.results[0].requests.length <= 4);
        else {
            assert.deepEqual(data.results[0].missing,['12/676/1422']);
            assert.equal(data.checked,8);
            assert.ok(data.results[0].ninety);
        }
        return;
    }
    assert.deepEqual(data.failures,[]);
    assert.equal(data.limited,false);
    assert.deepEqual(data.results.map(r => r.action),['start','jump','return']);
    const draws:string[] = [];
    const hashes = new Map<string,string>();
    for (const [tile,hash] of data.hashes) {
        assert.equal(hash,hashes.get(tile) ?? hash,'Changed repeat pixels for ' + tile);
        hashes.set(tile,hash);
    }
    for (const result of data.results) {
        assert.ok(result.center && result.ninety && result.complete && !result.missing?.length);
        const xs = result.action === 'jump' ? [680,681,682] : [674,675,676];
        const camera = xs.flatMap(x=>[1420,1421,1422].map(y=>[12,x,y].join('/')));
        assert.deepEqual(Object.keys(result.readyAt!).sort(),camera);
        const demanded = result.stages!.filter(s => s.stage === 'demand').map(s => s.tile);
        if (result.action !== 'return') assert.deepEqual(demanded.toSorted(),camera);
        draws.push(...demanded);
        assert.equal(new Set(demanded).size,demanded.length,'Duplicate draw');
        assert.deepEqual(new Set(result.attempts!.map(a=>a.tile)),new Set(demanded));
        for (const tile of demanded) {
            const attempts = result.attempts!.filter(a=>a.tile===tile);
            if (trace.source !== 'live') assert.equal(attempts.length,1,'Duplicate fixture dispatch');
            assert.ok(attempts.length <= 2);
            const attempt = attempts.at(-1)!;
            // A timed-out decode may have read an entire body on the first attempt.
            const stages = result.stages!.filter(s=>s.tile===tile && (s.stage !== 'read' || s.ms >= attempt.start));
            assert.equal(attempt.status,200);
            assert.deepEqual(stages.map(s=>s.stage),['demand','permit','read','decoded','canvas']);
            const [demand,permit,read,decoded,canvas] = stages.map(s=>s.ms);
            const times = [demand,permit,attempt.start,attempt.headers!,read,decoded,canvas,result.readyAt![tile]];
            assert.ok(times.every((time,i)=>time>=0 && (!i || time>=times[i-1])),JSON.stringify({tile,times}));
        }
    }
    assert.deepEqual(data.hashes.map(([tile])=>tile).sort(),draws.sort(),'Require one pixel hash per draw');
}
