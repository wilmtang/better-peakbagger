// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// MapLibre has no panes, so every overlay shares one band of the style
// directly below the vector anchor (labels, route, peaks). These ranks mirror
// the Leaflet pane z-indexes, so a layer's position never depends on the order
// the user toggled overlays in or on which basemap is showing.
export const OVERLAY_RANKS = { sentinel: 250, avalanche: 255, land: 260, cell: 262, snow: 265, slope: 270, strava: 275, custom: 280, wildfire: 350 } as const;
export type OverlayKind = keyof typeof OVERLAY_RANKS;

// Layer ids are owned by terrain-overlays (bpb-overlay-<kind>-<n>),
// custom-overlay-render (bpb-custom-…), terrain-avalanche (bpb-avalanche-…)
// and terrain-wildfires (bpb-fire-…).
export function overlayRank(id: string): number | undefined {
    const raster = /^bpb-overlay-(sentinel|land|cell|snow|slope|strava)-/.exec(id);
    if (raster) return OVERLAY_RANKS[raster[1] as OverlayKind];
    if (id.startsWith('bpb-custom-')) return OVERLAY_RANKS.custom;
    if (id.startsWith('bpb-avalanche-')) return OVERLAY_RANKS.avalanche;
    if (id.startsWith('bpb-fire-')) return OVERLAY_RANKS.wildfire;
    return undefined;
}

// The beforeId for a new layer of `kind`: the lowest overlay that ranks above
// it, otherwise the anchor. A new layer therefore lands on top of its own rank.
export function overlayBefore(order: readonly string[], kind: OverlayKind, anchor: string | undefined): string | undefined {
    const rank = OVERLAY_RANKS[kind];
    for (const id of order) {
        if (id === anchor) break;
        if ((overlayRank(id) ?? -Infinity) > rank) return id;
    }
    return anchor;
}

// Rebuild the band below the anchor after a basemap swap inserted layers
// around it. The sort is stable, so each owner's own sub-order (saved custom
// rows, fire fill/outline/points, zone fill/outline) survives.
export function restackOverlays(map: { moveLayer(id: string, beforeId?: string): void }, order: readonly string[], anchor: string | undefined): void {
    const overlays = order.filter(id => overlayRank(id) !== undefined)
        .sort((a, b) => overlayRank(a)! - overlayRank(b)!);
    for (const id of overlays) map.moveLayer(id, anchor);
}
