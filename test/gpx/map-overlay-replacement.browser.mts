/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureDom } from '../helpers/fixture-dom.mts';
import { waitFor } from '../helpers/fixture-page.mts';
import { createMapOverlay } from '../../src/gpx/map-overlay.ts';

// Leaflet as far as the route overlay uses it: polylines that join one map.
function leafletMap() {
    const layers = new Set<unknown>();
    return { layers, removeLayer(layer: unknown) { layers.delete(layer); } };
}
type FakeMap = ReturnType<typeof leafletMap>;

test('the GPX route returns when Peakbagger replaces its map on a basemap switch', async () => {
    const dom = new FixtureDom('<body><select id="selmap"><option value="L_OT">Open Topo</option></select></body>');
    const win = dom.window as unknown as { mapsPlaceholder: FakeMap; L: unknown; CustomEvent: typeof CustomEvent; dispatchEvent(event: Event): boolean; close(): void };
    try {
        win.L = { polyline: () => {
            const layer = { _map: null as FakeMap | null, addTo(map: FakeMap) { layer._map = map; map.layers.add(layer); return layer; }, bringToBack() {} };
            return layer;
        } };
        win.mapsPlaceholder = leafletMap();
        const frame = { contentWindow: win } as unknown as HTMLIFrameElement;
        const overlay = createMapOverlay({
            frameLifecycle: { current: () => frame },
            getSettings: () => ({ rememberMapLayer: false, mapLastLayer: '' }), setSettings() {},
            getRouteSegments: () => [[[46.85, -121.76], [46.86, -121.75]]],
            routeStyleFor: () => ({ color: '#e00', width: 4, casingColor: '#fff', casingWidth: 7 }),
            scheduleInvalidate() {},
        });
        overlay.scheduleRouteOverlay(); overlay.scheduleMapLayerSync();
        assert.equal(win.mapsPlaceholder.layers.size, 2, 'route and casing are drawn');
        // Google → Open Topo: `lmap.off(); lmap.remove(); LeafletInit()`; discovery announces the new map.
        const replacement = leafletMap(); win.mapsPlaceholder = replacement;
        win.dispatchEvent(new win.CustomEvent('bpb-map-ready', { detail: { map: replacement } }));
        await waitFor(dom, () => replacement.layers.size === 2, 2000);
        overlay.dispose();
    } finally { win.close(); }
});
