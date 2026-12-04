/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureDom } from '../helpers/fixture-dom.mts';
import { installMapDiscovery, type MapDiscoveryWindow } from '../../src/maps/map-discovery.ts';

// Leaflet's init hooks and event listeners, as far as discovery uses them.
function leafletLibrary() {
    const hooks: (() => void)[] = [];
    class LeafletMap {
        listeners = new Map<string, (() => void)[]>(); removedCount = 0;
        constructor() { for (const hook of hooks) hook.call(this); }
        on(type: string, listener: () => void) { this.listeners.set(type, [...this.listeners.get(type) || [], listener]); return this; }
        off() { this.listeners.clear(); return this; }
        remove() { this.removedCount++; for (const listener of this.listeners.get('unload') || []) listener(); return this; }
        static addInitHook(hook: () => void) { hooks.push(hook); }
    }
    return { Map: LeafletMap };
}

test('discovery reports a map Peakbagger removes after stripping its listeners', async () => {
    const dom = new FixtureDom('<body></body>'), win = dom.window;
    try {
        installMapDiscovery(win as unknown as MapDiscoveryWindow);
        const library = leafletLibrary(), page = win as unknown as { L: unknown; [key: symbol]: Set<unknown> };
        page.L = library;
        const ready: unknown[] = [], removed: unknown[] = [];
        win.addEventListener('bpb-map-ready', event => ready.push((event as CustomEvent).detail.map));
        win.addEventListener('bpb-map-removed', event => removed.push((event as CustomEvent).detail.map));
        const registry = page[Symbol.for('bpb.leafletMaps')]!;
        const map = new library.Map(); await Promise.resolve();
        assert.deepEqual(ready, [map]); assert.equal(registry.has(map), true);
        // MasterMap's regional switch: `lmap.off(); lmap.remove(); LeafletInit(...)`.
        map.off(); map.remove();
        assert.equal(map.removedCount, 1, 'Leaflet still removes the map');
        assert.deepEqual(removed, [map], 'owners hear the removal even without an unload listener');
        assert.equal(registry.has(map), false, 'a removed map leaves the registry');
        map.remove(); assert.deepEqual(removed, [map], 'removal is reported once');
        const brief = new library.Map(); brief.remove(); await Promise.resolve();
        assert.equal(ready.includes(brief), false, 'a map removed before discovery reports it is never announced');
        assert.equal(registry.has(brief), false);
    } finally { win.close(); }
});
