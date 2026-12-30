// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// One list, top row first, decides how overlays stack in the menu, on Leaflet
// and on MapLibre. Point markers stay above every area overlay, so they are
// pinned and never part of it.
export const PINNED_OVERLAYS: readonly string[] = Object.freeze(['snotel', 'wildfire']);
export const DEFAULT_OVERLAY_ORDER: readonly string[] = Object.freeze(['strava', 'slope', 'snow', 'cell', 'land', 'avalanche', 'sentinel']);
const MAX_IDS = 64;
const custom = (id: unknown): id is string => typeof id === 'string' && /^custom:[0-9a-f-]{36}$/.test(id);

/** A stored or relayed order, or null when it is not one. Ids of layers that no
 *  longer exist are allowed; `resolveOverlayOrder` drops them. */
export function readOverlayOrder(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length > MAX_IDS || new Set(value).size !== value.length
        || value.some(id => !DEFAULT_OVERLAY_ORDER.includes(id) && !custom(id))) return null;
    return [...value];
}

/** The complete order for these layers. The custom library keeps its own order,
 *  so a saved list only says where its places are among the built-in overlays.
 *  Without one, custom layers draw above every built-in area overlay. */
export function resolveOverlayOrder(saved: readonly string[] | null | undefined, customIds: readonly string[]): string[] {
    const known = (saved ?? []).filter(id => DEFAULT_OVERLAY_ORDER.includes(id) || customIds.includes(id));
    const isCustom = (id: string) => !DEFAULT_OVERLAY_ORDER.includes(id);
    const places = known.filter(isCustom).length, waiting = [...customIds];
    const order: string[] = places ? [] : waiting.splice(0);
    let filled = 0;
    for (const id of known) {
        if (!isCustom(id)) { order.push(id); continue; }
        order.push(waiting.shift()!);
        // A layer the list has not met joins the end of the custom layers.
        if (++filled === places) order.push(...waiting.splice(0));
    }
    // An overlay added in a later release goes above its default neighbor.
    for (const [index, id] of DEFAULT_OVERLAY_ORDER.entries()) {
        if (order.includes(id)) continue;
        const below = DEFAULT_OVERLAY_ORDER.slice(index + 1).find(next => order.includes(next));
        order.splice(below ? order.indexOf(below) : order.length, 0, id);
    }
    return order;
}

export const isDefaultOverlayOrder = (order: readonly string[]): boolean =>
    order.slice(order.length - DEFAULT_OVERLAY_ORDER.length).every((id, i) => id === DEFAULT_OVERLAY_ORDER[i]);

// Leaflet gives each overlay a pane. They fill the range above the basemap
// panes and below wildfires (350) and Leaflet's own vectors (400).
const BOTTOM_PANE = 250;
export const customOverlayPane = (id: string): string => `bpb-custom-overlay-${id.slice(id.indexOf(':') + 1)}`;
const paneName = (id: string) => id === 'avalanche' ? 'bpb-avalanche' : DEFAULT_OVERLAY_ORDER.includes(id) ? `bpb-overlay-${id}` : customOverlayPane(id);
export const overlayPaneZ = (order: readonly string[], id: string): number => {
    const index = order.indexOf(id);
    return BOTTOM_PANE + (index < 0 ? order.length : order.length - 1 - index);
};
export function stackLeafletPanes(map: { getPane(name: string): HTMLElement | undefined }, order: readonly string[]): void {
    for (const id of order) {
        const pane = map.getPane(paneName(id));
        if (pane) pane.style.zIndex = String(overlayPaneZ(order, id));
    }
}
