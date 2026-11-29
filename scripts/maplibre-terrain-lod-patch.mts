// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// MapLibre 6.13 through 6.19's TerrainTileManager.update omits the source's LOD
// callback from coveringTiles, although TileManager.update uses it for DEM
// downloads. Keep both grids on the same detail ladder. The compiled shape is the
// review gate, not the version number: routine releases that keep this call
// pass, and the terrain test and GPU smokes exercise each one. A rewritten call, a
// renamed private field or an upstream fix fails closed so the workaround gets
// reassessed. A version allowlist added only a false failure to every update.
//
// Minified identifiers are not part of that shape. 6.19 added a camera argument
// and the minifier renamed `update(e,t)`/`terrain:t` to `update(e,t,n)`/
// `terrain:n` with no behavioral change, which an exact-string anchor rejected.
// So the gate matches any identifier, but still requires it to be the terrain
// argument the same update forwards to its own tileManager.update.
const OPTIONS_TAIL = /maxzoom:this\.maxzoom,reparseOverscaled:!1,terrain:([A-Za-z_$][\w$]*)\}/g;
const UPDATE_HEADER = /update\(((?:[A-Za-z_$][\w$]*,)*[A-Za-z_$][\w$]*)\)\{this\.tileManager\.update\(\1\)/g;
const INJECTED = 'calculateTileZoom:this.tileManager._source.calculateTileZoom';
const REQUIRED_INTERNALS = ['this.tileManager=', 'tileManager._source'];
// The terrain update header and its coveringTiles call sit ~180 characters apart
// in 6.13-6.19; anything far beyond that is not the same short method.
const MAX_HEADER_DISTANCE = 1000;

export function patchMapLibreTerrainLod(source: string, version: string): string {
    const fail = () => new Error(`MapLibre ${version} terrain LOD patch no longer matches. Review or remove the workaround before building.`);
    const calls = [...source.matchAll(OPTIONS_TAIL)];
    if (calls.length !== 1 || source.includes(INJECTED)
        || REQUIRED_INTERNALS.some(internal => !source.includes(internal))) throw fail();
    const [call] = calls, terrain = call[1], at = call.index;
    const header = [...source.slice(Math.max(0, at - MAX_HEADER_DISTANCE), at).matchAll(UPDATE_HEADER)].at(-1);
    if (!header || header[1].split(',').at(-1) !== terrain) throw fail();
    // An upstream fix may add the callback anywhere in these options; never
    // ship a duplicate key past it.
    const options = source.lastIndexOf('{tileSize:this.tileSize', at);
    if (options < header.index! + Math.max(0, at - MAX_HEADER_DISTANCE)
        || source.slice(options, at + call[0].length).includes('calculateTileZoom')) throw fail();
    const close = at + call[0].length - 1;
    return '// Better Peakbagger: align terrain RTT and DEM LOD; see scripts/maplibre-terrain-lod-patch.mts.\n'
        + source.slice(0, close) + ',' + INJECTED + source.slice(close);
}
