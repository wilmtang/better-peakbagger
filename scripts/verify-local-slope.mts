// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { build } from 'esbuild';
// @ts-expect-error playwright-core/lib/coreBundle ships no declarations.
import { utils } from 'playwright-core/lib/coreBundle';
import { closeServer, createResourceStack, listenServer } from './resource-stack.mts';
import { createFixtureCertificate } from './browser-verification-fixtures.mts';
import { createVerificationRoot, launchVerificationChrome, launchVerificationFirefox, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';
import { snowMapDocument, snowMapDem } from './verify-snow-map-fixture.mts';
import { decodePng } from './browser-verification-png.mts';
import { referenceGrid } from '../test/helpers/slope-reference.mts';
import { slopePng } from '../test/helpers/slope-png.mts';
import type * as Lab from '../test/helpers/slope-lab.ts';

declare global { interface Window { slopeLab: typeof Lab } }

const [kind, mode, ...extra] = process.argv.slice(2);
assert.ok(['chrome', 'firefox'].includes(kind) && ['--live', '--replay', '--views'].includes(mode) && !extra.length,
    'Usage: node scripts/verify-local-slope.mts chrome|firefox --live|--replay|--views');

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
    let served = 0;
    const server = createServer(certificate, (request, response) => {
        const url = request.url!;
        if (url === '/') { response.writeHead(200, {'content-type':'text/html'}); response.end(html); return; }
        if (assets.has(url)) { response.writeHead(200, {'content-type':'text/javascript'}); response.end(assets.get(url)); return; }
        if (url.startsWith('/dem/')) {
            response.writeHead(200, {'content-type':'image/webp'}); response.end(snowMapDem); return;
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
        await page.exposeFunction('checkSlopePaint', async (cold: boolean, pitch = false) => {
            // Independently read browser-composited pixels after each action.
            // Ignore controls and the two wrap columns of the sawtooth ramp.
            const image = decodePng(await page.screenshot({clip:{x:0,y:0,width:459,height:545}}));
            let matching = 0, total = 0;
            const expected = cold ? [245,220,76] : [218,67,51];
            for (let y = 4; y < 540; y++) for (let x = 4; x < 455; x++) {
                if (x > 390 && y < 115 || y > 515) continue;
                if (pitch && (Math.abs(x - 229) > 55 || Math.abs(y - 272) > 55)) continue;
                const i = (y * image.width + x) * image.bpp;
                if (expected.every((value, c) => Math.abs(image.pixels[i + c] - value) < 3)) matching++;
                total++;
            }
            assert.ok(matching / total > .95, 'Incomplete painted slope coverage ' + matching / total);
        });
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
    assert.deepEqual(errors, []);
} finally { await resources.dispose(); }
