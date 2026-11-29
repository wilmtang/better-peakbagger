// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { patchMapLibreTerrainLod } from '../../scripts/maplibre-terrain-lod-patch.mts';

const original = await readFile(new URL('../../node_modules/maplibre-gl/dist/maplibre-gl.mjs', import.meta.url), 'utf8');
const { version } = JSON.parse(await readFile(new URL('../../node_modules/maplibre-gl/package.json', import.meta.url), 'utf8'));

// Execute the real distributed terrain update with an empty covering set. This
// exercises the omitted argument, without loading WebGL or mirroring its logic.
// Minified names and the update's arity change between releases (6.19 added a
// camera argument), so locate the method by its shape, not its identifiers.
type CoveringOptions = { calculateTileZoom?: () => number };
const coveringOptions = (source: string) => {
    const anchor = source.search(/maxzoom:this\.maxzoom,reparseOverscaled:!1,terrain:[\w$]+[,}]/);
    assert.ok(anchor > 0);
    const start = [...source.slice(0, anchor).matchAll(/update\([\w$,]*\)\{this\.tileManager\.update\(/g)].at(-1)?.index;
    const end = source.indexOf('}releaseRTT(', anchor) + 1;
    assert.ok(start !== undefined && start > 0 && end > start);
    let options: CoveringOptions | undefined;
    // The minifier renames coveringTiles in each release; read it from the call.
    const callee = source.slice(start, anchor).match(/of ([\w$]+)\((?:[\w$]+,)+\{tileSize:this\.tileSize/)?.[1];
    assert.ok(callee, 'the terrain update no longer calls coveringTiles in the expected form');
    // The options object is coveringTiles' last argument in every release.
    const context = vm.createContext({ [callee]: (...args: unknown[]) => { options = args.at(-1) as CoveringOptions; return []; } });
    const update = vm.runInContext(`(class { ${source.slice(start, end)} }).prototype.update`, context);
    const calculateTileZoom = () => 12;
    update.call({ tileManager: { update() {}, _source: { calculateTileZoom } },
        _tiles: {}, tileSize: 1024, minzoom: 0, maxzoom: 22 }, {}, {}, {});
    assert.ok(options);
    return { options, calculateTileZoom };
};

// Rewrites the pinned build into the other release's call shape (6.18 and earlier
// `update(e,t)` / `(e,{...terrain:t})`, 6.19 `update(e,t,n)` / `(e,t,{...terrain:n})`)
// with a fresh terrain identifier, as a minifier would between releases.
const twoArgument = /update\(e,(\w+)\)\{this\.tileManager\.update\(e,\1\)(.{0,400}?)of (\w+)\(e,\{tileSize(.{0,200}?)terrain:\1\}/s;
const threeArgument = /update\(e,t,(\w+)\)\{this\.tileManager\.update\(e,t,\1\)(.{0,400}?)of (\w+)\(e,t,\{tileSize(.{0,200}?)terrain:\1\}/s;
const otherMinifiedShape = (source: string) => twoArgument.test(source)
    ? source.replace(twoArgument, 'update(e,t,_terrain){this.tileManager.update(e,t,_terrain)$2of $3(e,t,{tileSize$4terrain:_terrain}')
    : source.replace(threeArgument, 'update(e,_terrain){this.tileManager.update(e,_terrain)$2of $3(e,{tileSize$4terrain:_terrain}');

test('the distributed terrain grid uses the same LOD callback as its DEM downloads', async () => {
    assert.equal(coveringOptions(original).options.calculateTileZoom, undefined,
        'the pinned upstream regression is still present; reassess this patch when upstream fixes it');
    const shipped = await readFile(new URL('../../dist/vendor/maplibre-gl.mjs', import.meta.url), 'utf8');
    const { options, calculateTileZoom } = coveringOptions(shipped);
    assert.equal(options.calculateTileZoom, calculateTileZoom);
    assert.equal(shipped, patchMapLibreTerrainLod(original, version));
    for (const file of ['maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs']) {
        assert.deepEqual(await readFile(new URL(`../../dist/vendor/${file}`, import.meta.url)),
            await readFile(new URL(`../../node_modules/maplibre-gl/dist/${file}`, import.meta.url)));
    }
});

test('the LOD workaround follows the compiled call rather than a version list', () => {
    for (const candidate of ['6.13.0', '6.15.0', '7.0.0']) {
        const { options, calculateTileZoom } = coveringOptions(patchMapLibreTerrainLod(original, candidate));
        assert.equal(options.calculateTileZoom, calculateTileZoom);
    }
});

test('the LOD workaround refuses changed, ambiguous, renamed or already patched input', () => {
    for (const source of [
        '', original + original, patchMapLibreTerrainLod(original, version),
        original.replaceAll('tileManager._source', 'tileManager._renamed'),
        original.replaceAll('this.tileManager=', 'this.manager='),
        original.replace(/reparseOverscaled:!1,terrain:([\w$]+)\}/, 'reparseOverscaled:!1,terrain:$1,calculateTileZoom:this.tileManager.getSource().calculateTileZoom}'),
        original.replace(/reparseOverscaled:!1,terrain:([\w$]+)\}/, 'reparseOverscaled:!1,terrain:notTheTerrainArgument}'),
        original.replace('{tileSize:this.tileSize,', '{tileSize:this.tileSize,calculateTileZoom:this.tileManager.getSource().calculateTileZoom,'),
    ]) assert.throws(() => patchMapLibreTerrainLod(source, version), /Review or remove/);
});

test('the LOD workaround survives minifier renames between releases', () => {
    const renamed = otherMinifiedShape(original);
    assert.notEqual(renamed, original, 'the pinned build is in neither known minified shape');
    const { options, calculateTileZoom } = coveringOptions(patchMapLibreTerrainLod(renamed, version));
    assert.equal(options.calculateTileZoom, calculateTileZoom);
});
