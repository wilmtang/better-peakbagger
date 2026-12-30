// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// MapLibre has no panes, so every overlay shares one band of the style
// directly below the vector anchor (labels, route, peaks). The saved order
// ranks the layers in it, so a layer's position never depends on the order the
// user toggled overlays in or on which basemap is showing.

// Layer ids are owned by terrain-overlays (bpb-overlay-<kind>-<n>),
// custom-overlay-render (bpb-custom-<source>-…), terrain-avalanche
// (bpb-avalanche-…) and terrain-wildfires (bpb-fire-…).
export function overlayRank(layer: string, order: readonly string[]): number | undefined {
    if (layer.startsWith('bpb-fire-')) return order.length + 1;
    const rank = (index: number) => index < 0 ? order.length : order.length - 1 - index;
    const raster = /^bpb-overlay-(sentinel|land|cell|snow|slope|strava)-/.exec(layer);
    if (raster) return rank(order.indexOf(raster[1]));
    if (layer.startsWith('bpb-avalanche-')) return rank(order.indexOf('avalanche'));
    if (layer.startsWith('bpb-custom-')) return rank(order.findIndex(id => id.startsWith('custom:') && layer.startsWith(`bpb-custom-${id.slice(7)}-`)));
    return undefined;
}

// The beforeId for a new or moved layer: the lowest overlay that ranks above
// it, otherwise the anchor. It therefore lands on top of its own overlay.
export function overlayBefore(layers: readonly string[], layer: string, anchor: string | undefined, order: readonly string[]): string | undefined {
    const own = overlayRank(layer, order) ?? -Infinity;
    for (const id of layers) {
        if (id === anchor) break;
        if ((overlayRank(id, order) ?? -Infinity) > own) return id;
    }
    return anchor;
}

// Rebuild the band below the anchor after the order changed or a basemap swap
// inserted layers around it. The sort is stable, so each owner's own sub-order
// (fire fill/outline/points, zone fill/outline) survives.
export function restackOverlays(map: { moveLayer(id: string, beforeId?: string): void }, layers: readonly string[], anchor: string | undefined, order: readonly string[]): void {
    const overlays = layers.filter(id => overlayRank(id, order) !== undefined)
        .sort((a, b) => overlayRank(a, order)! - overlayRank(b, order)!);
    for (const id of overlays) map.moveLayer(id, anchor);
}
