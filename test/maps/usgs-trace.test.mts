// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { cacheSource, checkTrace, markSlopeStages, replayDelay, slopeTargets, terrainTargets } from '../../scripts/usgs-trace.mts';
import { allowSlopeRequest, type Trace, type replay } from '../helpers/usgs-replay.ts';
import { terrainTileUrl } from '../../src/maps/slope-grid.ts';
import { overlayTileUrl } from '../../src/maps/map-overlay-providers.ts';

const trace:Trace = {targets:slopeTargets(),source:'trace'};

test('slope trace pins both grids and rejects new coordinates, extra attempts and changed fetch options', () => {
    const options:RequestInit = {credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'};
    assert.equal(Object.keys(trace.targets).length,18);
    const local = terrainTargets();
    assert.equal(Object.keys(local).length,18);
    for (const [url,tile] of Object.entries(trace.targets)) {
        const [z,x,y] = tile.split('/').map(Number);
        assert.equal(overlayTileUrl('slope',{z,x:x-4096,y}),url);
        const expected = new Set([tile]);
        const aws = terrainTileUrl({z,x,y});
        assert.equal(local[aws],tile);
        assert.ok(allowSlopeRequest({...trace,targets:local},expected,tile,aws,1,options));
        assert.ok(!allowSlopeRequest({...trace,targets:local},expected,tile,url,1,options));
        assert.ok(allowSlopeRequest(trace,expected,tile,url,2,options));
        assert.ok(!allowSlopeRequest(trace,new Set(),tile,url,1,options));
        assert.ok(!allowSlopeRequest(trace,expected,tile,url,3,options));
        assert.ok(!allowSlopeRequest(trace,expected,tile,url+'&v=1',1,options));
        for (const patch of [{cache:'reload'},{redirect:'follow'},{credentials:'include'},{referrerPolicy:'origin'},
            {headers:{'Cache-Control':'no-cache'}}] satisfies RequestInit[]) {
            assert.ok(!allowSlopeRequest(trace,expected,tile,url,1,{...options,...patch}));
        }
        assert.ok(replayDelay(x,y)>0);
    }
    assert.equal(replayDelay(676,1421),4234);
    assert.equal(replayDelay(682,1420),3555);
    assert.throws(()=>replayDelay(679,1420));
});

test('the browser can replay stale CDN metadata without making a network request', () => {
    const cachedHeaders = {tile:'12/675/1421',status:200,edge:'Miss from cloudfront'};
    assert.equal(cacheSource(cachedHeaders),'unknown');
    assert.equal(cacheSource({...cachedHeaders,disk:true,encodedBytes:0}),'disk');
    assert.equal(cacheSource({...cachedHeaders,cached:true}),'browser');
    assert.equal(cacheSource({...cachedHeaders,disk:true,wire:304}),'revalidated');
    assert.equal(cacheSource({...cachedHeaders,wire:200}),'edge-miss');
    assert.equal(cacheSource({...cachedHeaders,wire:200,edge:'Hit from cloudfront'}),'edge-hit');
});

test('slope probe refuses missing and ambiguous timing sites', async () => {
    const source = await readFile('src/maps/map-overlay-tiles.ts','utf8');
    assert.equal(markSlopeStages(source).match(/performance\.mark\('usgs'/g)?.length,6);
    assert.throws(()=>markSlopeStages(source.replace('await acquire(', 'await other(')),/permit/);
    assert.throws(()=>markSlopeStages(source+source),/demand/);
});

function sample() {
    const results = ['start','jump','return'].map(action => {
        const visible = Object.values(trace.targets).filter(id=>id.startsWith('12/68') === (action === 'jump'));
        return {action, visible, move:0, center:10, ninety:10, complete:10, missing:[],requests:[],
            readyAt:Object.fromEntries(visible.map(tile=>[tile,10])),
            stages:visible.flatMap(tile=>['demand','permit','read','decoded','canvas'].map((stage,i)=>({tile,stage,ms:i*2}))),
            attempts:visible.map(tile=>({tile,start:2,headers:3,status:200})),
        };
    });
    return {results,hashes:results.flatMap(r=>r.visible.map(tile=>[tile,tile] as const)),limited:false,stopped:false,
        overlappingFrames:0,readyOpacity:[],encode:0,decode:0,body:undefined,peak:4,aborted:0,checked:27,failures:[]} satisfies Awaited<ReturnType<typeof replay>>;
}

test('a replay needs the right camera, one hash per draw and no duplicate transfers', () => {
    checkTrace(sample(),trace);
    const wrong = sample(), missing = sample(), duplicate = sample(), outOfOrder = sample();
    wrong.results[2] = {...wrong.results[1],action:'return'};
    missing.hashes.splice(18);
    duplicate.results[0].attempts.push(duplicate.results[0].attempts[0]);
    outOfOrder.results[0].stages[1].ms = 8;
    for (const invalid of [wrong,missing,duplicate,outOfOrder]) assert.throws(()=>checkTrace(invalid,trace));
});
