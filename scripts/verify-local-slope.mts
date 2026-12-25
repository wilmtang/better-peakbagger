// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type * as Replay from '../test/helpers/usgs-replay.ts';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { dirname, join, relative } from 'node:path';
import { build } from 'esbuild';
// @ts-expect-error playwright-core/lib/coreBundle ships no declarations.
import { utils } from 'playwright-core/lib/coreBundle';
import { closeServer, createResourceStack, listenServer } from './resource-stack.mts';
import { createFixtureCertificate } from './browser-verification-fixtures.mts';
import { createVerificationRoot, launchVerificationChrome, launchVerificationFirefox, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';
import { snowMapDocument, snowMapDem } from './verify-snow-map-fixture.mts';
import { checkTrace, observeSlope, replayDelay, slopeTargets, terrainTargets, traceBundle } from './usgs-trace.mts';
import { decodePng } from './browser-verification-png.mts';
import { referenceGrid } from '../test/helpers/slope-reference.mts';
import { slopePng } from '../test/helpers/slope-png.mts';
import type * as Lab from '../test/helpers/slope-lab.ts';

declare global { interface Window { slopeLab: typeof Lab; usgsReplay: typeof Replay; baseline: typeof Replay;
    checkSlopePaint(cold:boolean, pitch?:boolean, reduced?:boolean):Promise<void> } }

const [kind, mode, ...extra] = process.argv.slice(2);
const fade = mode === '--usgs-fade';
const local = mode === '--slope-live';
const liveTrace = local || mode === '--usgs-live';
const tracing = liveTrace || mode === '--usgs-trace';
const paired = fade || mode === '--usgs-pairs', usgs = paired || mode === '--usgs';
assert.ok(['chrome', 'firefox'].includes(kind) && (tracing || usgs || ['--live', '--replay', '--views'].includes(mode))
    && (paired ? extra.length === 1 && /^[0-9a-f]{7,40}$/.test(extra[0]) : !extra.length),
'Usage: node scripts/verify-local-slope.mts chrome|firefox --live|--replay|--views|--slope-live|--usgs-live|--usgs-trace|--usgs|--usgs-pairs|--usgs-fade <baseline commit>');

function ramp(size: number, rise: number) {
    const data = Buffer.alloc(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        // Use different color bands across the two disjoint z12 grids.
        const h = 32768 + (i % 128 - 64) * rise;
        data[i * 4] = h >> 8; data[i * 4 + 1] = h & 255;
        data[i * 4 + 2] = h * 256 & 255; data[i * 4 + 3] = 255;
    }
    return data;
}
const resources = createResourceStack();
try {
    const temporaryRoot = await createVerificationRoot(resources, 'bpb-slope-');
    console.log({temporaryRoot});
    const certificate = await createFixtureCertificate({directory:temporaryRoot});
    resources.defer('slope certificate', () => certificate.remove());
    const js = async (entry: string, globalName?: string) => (await build({entryPoints:['test/helpers/' + entry + '.ts'],
        bundle:true, format:'iife', globalName, write:false})).outputFiles[0].contents;
    const html = mode === '--live' ? '<!doctype html>' : await snowMapDocument();
    const assets = new Map<string, Uint8Array>([['/slope-worker.js', await js('slope-worker')]]);
    for (const name of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs']) {
        assets.set('/' + name, await readFile('dist/vendor/' + name));
    }
    const patterns = [20.25, 12.25].map((rise, index) => ({
        aws: slopePng(ramp(256, rise)),
        mapterhorn: utils.encodeWebp({width:512, height:512, data:ramp(512, rise)}, {lossless:true}) as Buffer,
        usgs: slopePng(Buffer.alloc(256 * 256 * 4, Buffer.from(index ? [245,220,76,255] : [218,67,51,255]))),
    }));
    const errors: string[] = [];
    let served = 0, bytes = 0;
    const attempts = new Map<string,number>();
    const fixtureTiles = new Map<string,{png:Buffer; hash:string}>();
    const expectedTiles = new Map<string,string>();
    function fixtureTile(z:number,x:number,y:number) {
        const key = [z,x,y].join('/');
        let tile = fixtureTiles.get(key);
        if (!tile) {
            // A mostly uniform field keeps the screenshot check independent
            // of engine sampling. Encode tile identity and all bands in a
            // small patch and exercise transparent pixels on all four edges.
            const pixels = Buffer.alloc(256*256*4,Buffer.from(z === 13 || x * 2 ** (12-z) >= 678 ? [245,220,76,255] : [218,67,51,255]));
            const colors = [0xf5dc4cff,0xf09730ff,0xda4333ff,0x97337eff,0x462d70ff,0];
            const code = z * 2 ** 30 + x * 2 ** 15 + y;
            for (let i=0;i<256;i++) {
                const offset = ((i+120)*256+120)*4;
                if (i<16) for (let j=0;j<16;j++) pixels.writeUInt32BE(colors[Math.floor(code/6**i + j)%6],offset+j*4);
                if (i%8 === 0) for (const at of [i,255*256+i,256*i,256*i+255]) pixels.writeUInt32BE(0,at*4);
            }
            tile = {png:slopePng(pixels),hash:createHash('sha256').update(pixels).digest('hex')};
            fixtureTiles.set(key,tile);
        }
        expectedTiles.set(key,tile.hash);
        return tile.png;
    }
    const server = createServer(certificate, (request, response) => {
        const url = request.url!;
        if (url === '/') { response.writeHead(200, {'content-type':'text/html'}); response.end(html); return; }
        if (assets.has(url)) { response.writeHead(200, {'content-type':'text/javascript'}); response.end(assets.get(url)); return; }
        if (url.startsWith('/dem/')) {
            response.writeHead(200, {'content-type':'image/webp'}); response.end(snowMapDem); return;
        }
        if (url.startsWith('/usgs/')) {
            const [,,,scenario,encoded] = url.split('/');
            const target = new URL(decodeURIComponent(encoded));
            const [west,,east,north] = target.searchParams.get('bbox')!.split(',').map(Number);
            const n = Math.round(40075016.68557849/(east-west));
            const x = Math.round((.5 + west / 40075016.68557849)*n), y = Math.round((.5 - north / 40075016.68557849)*n);
            const attempt = (attempts.get(url) ?? 0)+1;
            attempts.set(url,attempt);
            if (request.headers.cookie || request.headers.referer) errors.push('Unexpected credentials or referrer');
            const central = x === 675 && y === 1420 || x >= 674 && x <= 676 && y === 1421;
            served++;
            // Keep siblings pending until the loader aborts them on the 429.
            if (scenario === 'limited' && !central) errors.push('Dispatched past the rate limit');
            if (scenario === 'limited' && (x !== 675 || y !== 1421)) return;
            if (scenario === 'limited' || scenario === 'missing' && x === 676 && y === 1422) {
                response.writeHead(scenario === 'limited' ? 429 : 404, {'cache-control':'no-store','retry-after':'60'});
                response.end();
                return;
            }
            const transient = scenario === 'retry' && central && attempt === 1;
            const delay = scenario === 'trace' ? replayDelay(x,y) : scenario === 'retry' ? central ? 20 : 155
                : scenario === 'mixed' && (x + y)%3 === 0 ? 230 : 55;
            const body = transient ? Buffer.alloc(0) : target.hostname === 'elevation.nationalmap.gov'
                ? fixtureTile(Math.log2(n),x,y) : patterns[0].usgs;
            bytes += body.length;
            setTimeout(() => {
                response.writeHead(transient ? 503 : 200, {'content-type':'image/png',
                    'cache-control':transient || scenario === 'expired' ? 'no-cache' : 'public, max-age=600'});
                response.end(body);
            }, delay);
            return;
        }
        const provider = /^\/tiles\/\w+\/(aws|mapterhorn|usgs)\//.exec(url)?.[1];
        if (!provider) { response.writeHead(404); response.end(); return; }
        if (request.headers.cookie || request.headers.referer) {
            errors.push('Unexpected credentials or referrer');
            response.writeHead(400); response.end(); return;
        }
        const target = new URL(decodeURIComponent(url.split('/').at(-1)!));
        const column = provider === 'usgs'
            ? Math.round((parseFloat(target.searchParams.get('bbox')!) / 40075016.68557849 + .5) * 4096)
            : Number(target.pathname.split('/').at(-2)) * (provider === 'mapterhorn' ? 2 : 1);
        const pattern = patterns[Number(column >= 678)];
        served++;
        // Fixed response delays exercise the timer, never used as live evidence.
        setTimeout(() => {
            response.writeHead(200, {'cache-control':'public, max-age=600', 'content-type':provider === 'mapterhorn' ? 'image/webp' : 'image/png'});
            response.end(provider === 'mapterhorn' ? pattern.mapterhorn : provider === 'aws' ? pattern.aws : pattern.usgs);
        }, provider === 'usgs' ? 180 : 25);
    });
    resources.defer('slope fixture', () => closeServer(server));
    await listenServer(server, 0, '127.0.0.1');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const profile = join(temporaryRoot, 'profile');
    const viewport = {width: 1280, height: 720};
    const context = kind === 'chrome'
        ? await launchVerificationChrome(resources, 'slope Chrome', profile, {viewport, ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
            hosts: [PEAKBAGGER_HOST_RULE], trustArgs: certificate.chromeTrustArgs})
        : await launchVerificationFirefox(resources, 'slope Firefox', profile, {viewport, firefoxUserPrefs:{
            'webgl.disabled':false, 'webgl.disable-angle':false, 'webgl.sanitize-unmasked-renderer':false,
        }});
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`https://www.peakbagger.com:${address.port}/`);
    await page.addScriptTag({content: Buffer.from(await js('slope-lab', 'slopeLab')).toString()});
    console.log({kind, version: context.browser()?.version(), viewport, mode, hidden: true});
    if (mode === '--live') {
        const sites = [
            {x:675, y:1421, z:12}, {x:674, y:1420, z:12},
            {x:5403, y:11370, z:15}, {x:5395, y:11361, z:15},
        ];
        const rejected = new Set<string>();
        for (const tile of sites) {
            const grid = await referenceGrid(tile);
            const samples = await page.evaluate(({coords, values}) => window.slopeLab.sample(coords, values), {coords:tile, values:[...grid]});
            console.log(JSON.stringify({tile, samples}));
            assert.equal(samples.length, 2);
            for (const row of samples) {
                if (row.paired < 60000 || row.steep < 1000 || row.missing || row.failed || !row.baseline
                    || row.median === null || row.median > 2 || row.p95 === null || row.p95 > 5
                    || row.hits < row.baseline.hits || row.falsePositive > row.baseline.falsePositive) rejected.add(row.source);
            }
        }
        console.log({rejected:[...rejected], scope:'Two steep locations at two zooms only. No release approval.'});
        if (rejected.size === 2) process.exitCode = 1;
    } else {
        const live = mode === '--views';
        const renderer = await page.evaluate(() => {
            const gl = document.createElement('canvas').getContext('webgl2');
            const info = gl?.getExtension('WEBGL_debug_renderer_info');
            return info ? String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
        });
        assert.ok(renderer && !/swiftshader|software|llvmpipe/i.test(renderer), renderer);
        console.log({renderer});
        let cases = 0;
        await page.exposeFunction('checkSlopePaint', async (cold: boolean, pitch = false, reduced = false) => {
            // Independently read browser-composited pixels after each action.
            // Ignore controls and the two wrap columns of the sawtooth ramp.
            const image = decodePng(await page.screenshot({clip:{x:0,y:0,width:459,height:545}}));
            let matching = 0, total = 0;
            const expected = reduced ? [219,132,117] : cold ? [245,220,76] : [218,67,51];
            for (let y = 4; y < 540; y++) for (let x = 4; x < 455; x++) {
                if (x > 390 && y < 115 || y > 515) continue;
                if (pitch && (Math.abs(x - 229) > 55 || Math.abs(y - 272) > 55)) continue;
                const i = (y * image.width + x) * image.bpp;
                if (expected.every((value, c) => Math.abs(image.pixels[i + c] - value) < 3)) matching++;
                total++;
            }
            assert.ok(matching / total > .95, 'Incomplete painted slope coverage ' + matching / total);
        });
        if (tracing) {
            const targets = local ? terrainTargets() : slopeTargets(), bundle = await traceBundle();
            const css = await readFile('dist/css/map-layers.css','utf8');
            const surfaces = liveTrace ? ['live'] : ['native','embedded','new-tab','maplibre','limited','missing'];
            for (const surface of surfaces) {
                const trace:Replay.Trace = {targets,local,source:surface === 'live' || surface === 'limited' || surface === 'missing' ? surface : 'trace'};
                const engine = surface === 'maplibre' ? 'maplibre' : 'leaflet';
                const owner = surface === 'new-tab' ? await context.newPage() : page;
                if (owner !== page) await owner.goto(page.url());
                if (surface === 'embedded') await owner.evaluate(() => {
                    const frame = document.createElement('iframe');
                    frame.name = 'native'; frame.width = '459'; frame.height = '545';
                    frame.style.cssText = 'position:absolute;inset:0;z-index:2000';
                    frame.src = location.href; document.body.append(frame);
                });
                const target = surface === 'embedded' ? await (await owner.locator('iframe[name=native]').elementHandle()).contentFrame() : owner;
                assert.ok(target);
                await target.waitForFunction(() => !!window.mapsPlaceholder);
                await target.addScriptTag({content:bundle});
                await target.addStyleTag({content:css});
                const finish = kind === 'chrome' ? await observeSlope(owner,trace) : undefined;
                const before = served, initial = bytes;
                const data = await target.evaluate(config => window.usgsReplay.replay(config.engine,'shared','mixed',false,true,config.trace),
                    {engine,trace} as const);
                const transfers = await finish?.();
                console.log(JSON.stringify({utc:new Date(),surface,engine,fixtureRequests:served-before,fixtureBytes:bytes-initial,
                    transfers:transfers ?? 'unknown',...data}));
                if (surface === 'live') assert.ok(!transfers?.some(row=>row.wire === 429),'Slope provider rate limit');
                checkTrace(data,trace);
                if (trace.source === 'trace') {
                    assert.equal(served-before,surface === 'native' ? 18 : 0,'Unexpected fixture cache misses on ' + surface);
                    for (const [id,hash] of data.hashes) assert.equal(hash,expectedTiles.get(id),'Changed pixels for ' + id);
                }
                if (transfers && !data.failures.length) {
                    assert.deepEqual(transfers.map(row=>row.tile).sort(),
                        data.results.flatMap(result=>result.attempts!.map(call=>call.tile)).sort());
                }
                if (surface === 'embedded') await owner.locator('iframe').evaluate(frame => frame.remove());
                if (owner !== page) await owner.close();
                cases++;
            }
            assert.equal(cases,liveTrace ? 1 : 6);
        } else if (usgs) {
            await page.addScriptTag({content:Buffer.from(await js('usgs-replay','usgsReplay')).toString()});
            const css = await readFile('dist/css/map-layers.css','utf8');
            const originalCss = paired ? execFileSync('git',['show',extra[0] + ':src/maps/map-layers.css'],{encoding:'utf8'}) : '';
            const stylesheet = await page.addStyleTag({content:css});
            if (paired) {
                // Keep PNG compression off the first baseline's critical path.
                for (let x=674;x<=676;x++) for (let y=1420;y<=1422;y++) fixtureTile(12,x,y);
                // Only substitute the three owners under test. Both sides run
                // the same harness, pinned dependencies, fixture and cameras.
                const baseline = await build({entryPoints:['test/helpers/usgs-replay.ts'],bundle:true,write:false,
                    globalName:'baseline',format:'iife',plugins:[{name:'baseline',setup(builder) {
                        builder.onLoad({filter:/\/(map-overlay-tiles|map-overlay-leaflet|terrain-overlays)\.ts$/}, args => ({
                            contents:execFileSync('git',['show',extra[0] + ':' + relative(process.cwd(),args.path)]),resolveDir:dirname(args.path),loader:'ts',
                        }));
                    }}]});
                await page.addScriptTag({content:baseline.outputFiles[0].text});
            }
            const times = new Map<string, {center:number; ninety:number; complete:number}[]>();
            for (const engine of ['leaflet','maplibre'] as const) {
                if (fade && engine !== 'leaflet') continue;
                const scenarios: Replay.Scenario[] = fade ? ['equal','retry'] : paired ? ['retry'] : ['equal','mixed','retry','expired','competing'];
                if (!paired && engine === 'leaflet') scenarios.unshift('rapid');
                for (const scenario of scenarios) for (let i=0;i<(paired ? 10 : 1);i++) {
                    const variants = paired ? ['baseline','usgsReplay'] as const : ['usgsReplay'] as const;
                    for (const variant of i%2 ? [...variants].reverse() : variants) {
                        await stylesheet.evaluate((node,text) => { node.textContent = text; },variant === 'baseline' ? originalCss : css);
                        expectedTiles.clear();
                        const before = served, initial = bytes;
                        const moves = scenario === 'mixed' || scenario === 'expired';
                        const data = await page.evaluate(config => window[config.variant].replay(config.engine,config.run,
                            config.scenario,config.martin,config.moves), {variant,engine,run:String(++cases),scenario,martin:scenario === 'expired',moves});
                        const {hashes,...metrics} = data;
                        if (variant === 'usgsReplay' && engine === 'leaflet') {
                            assert.ok(data.readyOpacity.length > 0);
                            assert.ok(data.readyOpacity.every(value => value === 1),
                                'A rendered slope tile is still fading at tileload: ' + data.readyOpacity.join(','));
                        }
                        for (const [id,hash] of hashes) assert.equal(hash,expectedTiles.get(id),'Changed RGBA in tile ' + id);
                        if (scenario === 'retry' || scenario === 'equal') {
                            assert.equal(hashes.length,9);
                            assert.deepEqual(new Map(hashes),expectedTiles);
                            const requests = data.results[0].requests;
                            const affected = ['12/675/1421','12/675/1420','12/674/1421','12/676/1421'];
                            assert.deepEqual(requests.slice(0,4).map(r => r[0]).sort(),affected.sort());
                            for (let x=674;x<=676;x++) for (let y=1420;y<=1422;y++) {
                                const id = [12,x,y].join('/');
                                assert.deepEqual(requests.filter(r => r[0] === id).map(r => r[2]),
                                    scenario === 'retry' && affected.includes(id) ? [503,200] : [200]);
                            }
                        }
                        console.log(JSON.stringify({engine,scenario,variant,i,served:served-before,bytes:bytes-initial,...metrics}));
                        if (fade) {
                            const key = scenario + variant, samples = times.get(key) || [];
                            samples.push(data.results[0]);
                            times.set(key,samples);
                        }
                        if (scenario === 'retry') assert.equal(served-before,13);
                        if (scenario === 'equal') assert.equal(served-before,9);
                    }
                }
            }
            assert.equal(cases,paired ? 40 : 11);
            if (fade) for (const scenario of ['equal','retry']) {
                for (const metric of ['center','ninety','complete'] as const) {
                    const summary = (variant:string) => {
                        const values = times.get(scenario + variant)!.map(row => row[metric]).sort((a,b) => a-b);
                        assert.equal(values.length,10);
                        return {median:(values[4]+values[5])/2,worst:values[9]};
                    };
                    const before = summary('baseline'), after = summary('usgsReplay');
                    console.log(JSON.stringify({scenario,metric,before,after}));
                    if (metric === 'ninety') assert.ok(before.median - after.median >= Math.max(100,before.median*.2),
                        'Slope time to 90% at full opacity missed the proposed improvement');
                    for (const stat of ['median','worst'] as const) assert.ok(after[stat] <= before[stat]+Math.max(1000/60,before[stat]*.05),
                        'Slope regression in ' + metric + ' ' + stat);
                }
            }
        } else {
            for (const engine of ['leaflet', 'maplibre'] as const) {
                if (live && engine === 'maplibre') continue; // Limit live traffic.
                for (const center of [{latitude:48.1494, longitude:-120.6329}, {latitude:48.2106, longitude:-120.7212}]) {
                    for (const source of ['usgs', 'mapterhorn', 'aws'] as const) {
                        const before = served;
                        const results = await page.evaluate(config => window.slopeLab.view(config.source, config.engine,
                            config.center, config.live, config.run), {source, engine, center, live, run:String(++cases)});
                        console.log(JSON.stringify({engine, center, source, served:served - before, results}));
                        if (results.length !== 3 || results.some(row => row.errors || row.ready !== 9 || row.tiles !== 9
                        || (!live && source !== 'usgs' && (row.angle === null || row.angle < (row.scenario === 'cold' ? 20 : 35) || row.angle >= (row.scenario === 'cold' ? 30 : 40))))) process.exitCode = 1;
                        if (!live) {
                            const expected = source === 'aws' ? 50 : 18;
                            if (engine === 'leaflet' || source === 'usgs') assert.equal(served - before, expected);
                            else assert.ok(served - before >= expected, 'Missing network requests');
                        }
                    }
                    if (live) break;
                }
            }
            assert.equal(cases, live ? 3 : 12);
        }
    }
    assert.deepEqual(errors, []);
} finally { await resources.dispose(); }
