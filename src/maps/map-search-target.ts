// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// MAIN-world map side of the Peak page's "Go to coordinates" search. The view
// (CoordinateSearch.svelte) runs in the isolated world and mounts into the
// slot this module asks the Overlays row for. This side validates commands,
// moves the bound Leaflet map, owns the search pin and its pane, projects the
// point for the location menu, and relays the pin to 3D terrain. It holds no
// Svelte: this bundle runs in the page's own JavaScript world.
//
// Protocol (same-window postMessage, `__bpbMapSearch`):
//   view → here  { dir: 'toPage', type: 'go', latitude, longitude, requestId } | { type: 'clear' } | { type: 'hello' }
//   here → view  { dir: 'toCS', type: 'state', mapReady, pinned, requestId?, outcome? }
// Page scripts can post the same messages, and window user activation stays
// live for seconds after any click on the page. So `go` is accepted only right
// after a trusted click or Enter inside the search control itself (page
// scripts cannot forge isTrusted), consumed once, and its point is
// re-validated.

import { validPoint } from './coordinate-parse.ts';

export interface SearchPoint { readonly lat: number; readonly lon: number }
interface LatLng { lat: number; lng: number }
interface Point { x: number; y: number }
export interface SearchLeafletMap {
    getContainer(): HTMLElement;
    getZoom(): number;
    getSize(): Point;
    getCenter(): LatLng;
    latLngToContainerPoint(latlng: [number, number]): Point;
    project(latlng: [number, number], zoom: number): Point;
    unproject(point: Point | [number, number], zoom: number): LatLng;
    getBoundsZoom(bounds: unknown, inside: boolean, padding: Point | [number, number]): number;
    flyToBounds(bounds: unknown, options: Record<string, unknown>): unknown;
    fitBounds(bounds: unknown, options: Record<string, unknown>): unknown;
    flyTo(center: LatLng | [number, number], zoom: number, options: Record<string, unknown>): unknown;
    setView(center: LatLng | [number, number], zoom: number, options: Record<string, unknown>): unknown;
    panBy(offset: [number, number], options: Record<string, unknown>): unknown;
    stop?(): unknown;
    getPane(name: string): HTMLElement | undefined;
    createPane(name: string): HTMLElement;
    on(type: string, listener: (event?: unknown) => void): unknown;
    off(type: string, listener: (event?: unknown) => void): unknown;
}
export interface SearchLeaflet {
    marker(latlng: [number, number], options: Record<string, unknown>): SearchMarker;
    divIcon(options: Record<string, unknown>): unknown;
    latLngBounds(a: [number, number], b: [number, number]): unknown;
}
interface SearchMarker {
    addTo(map: unknown): SearchMarker;
    remove(): unknown;
    on(type: string, listener: (event?: unknown) => void): unknown;
}
export interface SearchBinding { readonly map: SearchLeafletMap; readonly L: SearchLeaflet; readonly frame: HTMLIFrameElement | null }
interface Insets { top: number; left: number; bottom: number; right: number }
interface Rect { left: number; top: number; right: number; bottom: number }
interface MenuTarget {
    show(data: unknown, target: HTMLElement, returnTo?: HTMLElement | null): boolean | void;
    close(): void;
}
export interface MapSearchTargetOptions {
    readonly win: Window & typeof globalThis;
    readonly slot: HTMLElement;
    readonly menu: MenuTarget;
    // Extension chrome that may cover the map, in this window's client coordinates.
    readonly occluders: () => Rect[];
    readonly terrain: (type: string, detail: Record<string, unknown>) => void;
    // Tests replace the trusted-gesture gate; production never passes it.
    readonly userGo?: () => boolean;
}

export const SEARCH_PANE = 'bpbSearchPin';
// Leaflet zooms; MapLibre's are one level lower (512 px tiles).
export const SEARCH_ZOOM = Object.freeze({ near: 9, floor: 13, cap: 16 });
const EDGE = 24;
// Half the pin's 22 px icon plus its halo.
const PIN_CLEARANCE = 14;
const MOVE_TIMEOUT_MS = 4000;
// The view posts `go` within the same trusted event; this only absorbs
// message delivery delay.
const GESTURE_MS = 1000;

const rectOf = (box: DOMRect | Rect): Rect => ({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });

// The map's usable area: its rect inset by EDGE, further inset on the side of
// each covering control that costs the least room. Returns container-relative
// insets.
export function visibleInsets(map: Rect, occluders: readonly Rect[]): Insets {
    const width = map.right - map.left, height = map.bottom - map.top;
    const insets: Insets = { top: EDGE, left: EDGE, bottom: EDGE, right: EDGE };
    for (const box of occluders) {
        if (box.right <= map.left || box.left >= map.right || box.bottom <= map.top || box.top >= map.bottom) continue;
        const options: [keyof Insets, number, number][] = [
            ['top', box.bottom - map.top + 8, width], ['left', box.right - map.left + 8, height],
            ['bottom', map.bottom - box.top + 8, width], ['right', map.right - box.left + 8, height],
        ];
        const [side, inset] = options.map(([key, value, span]) => [key, value, value * span] as const)
            .reduce((best, next) => next[2] < best[2] ? next : best);
        insets[side] = Math.max(insets[side], inset);
    }
    // A covered small map keeps a usable center rather than an empty area.
    if (width - insets.left - insets.right < 48 || height - insets.top - insets.bottom < 48) return { top: 8, left: 8, bottom: 8, right: 8 };
    return insets;
}

export const insideInsets = (point: Point, size: Point, insets: Insets) =>
    point.x >= insets.left && point.x <= size.x - insets.right && point.y >= insets.top && point.y <= size.y - insets.bottom;

// The zoom a Go settles on: frame the summit and point when they are near
// enough, otherwise center the point alone.
export function searchZoom(fitZoom: number, currentZoom: number, offset = 0): { frame: boolean; zoom: number } {
    const near = SEARCH_ZOOM.near - offset, floor = SEARCH_ZOOM.floor - offset, cap = SEARCH_ZOOM.cap - offset;
    if (Number.isFinite(fitZoom) && fitZoom >= near) return { frame: true, zoom: Math.min(fitZoom, Math.max(currentZoom, floor), cap) };
    return { frame: false, zoom: Math.max(currentZoom, floor) };
}

export function createMapSearchTarget({ win, slot, menu, occluders, terrain, userGo }: MapSearchTargetOptions) {
    const doc = win.document;
    let gestureAt = -Infinity;
    // Only the submit gestures arm the gate: a click on Go or Enter in the
    // input. Opening the panel, focusing the input or Clear pin do not.
    const gesture = (event: Event) => {
        if (!event.isTrusted || event.type === 'keydown' && (event as KeyboardEvent).key !== 'Enter') return;
        const target = event.target as Element | null;
        try {
            const submit = target?.closest?.('[data-bpb-search-submit]');
            if (submit && slot.contains(submit) && (event.type === 'click') === (submit.tagName === 'BUTTON')) gestureAt = win.performance.now();
        } catch { /* Not an element. */ }
    };
    win.addEventListener('click', gesture, true); win.addEventListener('keydown', gesture, true);
    const trustedGo = userGo ?? (() => {
        const ok = win.navigator.userActivation?.isActive === true && win.performance.now() - gestureAt <= GESTURE_MS;
        gestureAt = -Infinity;
        return ok;
    });
    const summit = readSummit(slot);
    let binding: SearchBinding | null = null, marker: SearchMarker | null = null, pin: SearchPoint | null = null;
    let terrainReady = false, disposed = false;
    // One search's move: Leaflet move events we caused, versus the user's.
    let pending: { generation: number; expected: number; phase: 'moving' | 'rechecking'; timer: number } | null = null;
    let generation = 0;
    const reducedMotion = () => win.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const trigger = () => slot.querySelector<HTMLElement>('[data-bpb-search-trigger]');
    const reply = (detail: Record<string, unknown> = {}) => win.postMessage({ __bpbMapSearch: true, dir: 'toCS', type: 'state',
        mapReady: binding !== null || terrainReady, pinned: pin !== null,
        ...(pin ? { latitude: pin.lat, longitude: pin.lon } : {}), ...detail }, win.location.origin);

    // Client rect of the bound map container in this window's coordinates.
    const mapRect = (current: SearchBinding): Rect | null => {
        const box = current.map.getContainer().getBoundingClientRect();
        if (!box.width || !box.height) return null;
        if (!current.frame) return rectOf(box);
        const frame = current.frame.getBoundingClientRect();
        const left = frame.left + current.frame.clientLeft + box.left, top = frame.top + current.frame.clientTop + box.top;
        return { left, top, right: left + box.width, bottom: top + box.height };
    };
    const insetsFor = (rect: Rect) => visibleInsets(rect, occluders());

    const cancelPending = () => { if (pending) win.clearTimeout(pending.timer); pending = null; };
    const placeMarker = () => {
        marker?.remove(); marker = null;
        if (!binding || !pin) return;
        const { map, L } = binding;
        try {
            if (!map.getPane(SEARCH_PANE)) {
                const pane = map.createPane(SEARCH_PANE);
                // Above markerPane (600) so a pin on the summit is not hidden
                // under Peakbagger's marker, below tooltips and popups.
                pane.style.zIndex = '640'; pane.style.pointerEvents = 'none';
            }
            const icon = L.divIcon({ className: 'bpb-search-pin', html: '<span class="bpb-search-pin-dot"></span>', iconSize: [22, 22], iconAnchor: [11, 11] });
            marker = L.marker([pin.lat, pin.lon], { icon, pane: SEARCH_PANE, keyboard: false, interactive: true, bubblingMouseEvents: false, title: 'Searched location' }).addTo(map);
            marker.on('click', () => { cancelPending(); openMenu(false, false); });
        } catch (error) { console.warn('Better Peakbagger: search pin could not be drawn', error); marker = null; }
    };
    // A Go opens the menu as if from the keyboard: focus enters it and Escape
    // returns to the search trigger. A click on the pin behaves like a
    // right-click there.
    const openMenu = (requireVisible: boolean, fromSearch = true) => {
        if (!binding || !pin) return;
        const rect = mapRect(binding);
        if (!rect) return;
        const point = binding.map.latLngToContainerPoint([pin.lat, pin.lon]);
        const x = rect.left + point.x, y = rect.top + point.y;
        const width = win.innerWidth || doc.documentElement.clientWidth, height = win.innerHeight || doc.documentElement.clientHeight;
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom || (requireVisible && (x < 0 || y < 0 || x > width || y > height))) return;
        // Open just past the pin's ring so the readout does not cover it.
        menu.show({ latitude: pin.lat, longitude: pin.lon, x: Math.min(x + PIN_CLEARANCE, rect.right), y: Math.min(y + PIN_CLEARANCE, rect.bottom), keyboard: fromSearch },
            binding.frame || binding.map.getContainer(), fromSearch ? trigger() : null);
    };
    const finish = (owner: number) => {
        if (!pending || pending.generation !== owner) return;
        cancelPending(); openMenu(true);
    };
    const moveStarted = () => {
        if (!pending) return;
        if (pending.expected > 0) pending.expected--;
        else cancelPending();
    };
    const interrupted = () => cancelPending();
    const moveEnded = () => {
        if (!pending || !binding || !pin) return;
        pending.expected = 0;
        if (pending.phase === 'rechecking') { finish(pending.generation); return; }
        const rect = mapRect(binding);
        if (!rect) { cancelPending(); return; }
        // Fractional zoom snapping or a wrapped panel can still clip the point.
        const size = binding.map.getSize(), insets = insetsFor(rect);
        const point = binding.map.latLngToContainerPoint([pin.lat, pin.lon]);
        if (insideInsets(point, size, insets)) { finish(pending.generation); return; }
        const dx = point.x < insets.left ? point.x - insets.left : point.x > size.x - insets.right ? point.x - (size.x - insets.right) : 0;
        const dy = point.y < insets.top ? point.y - insets.top : point.y > size.y - insets.bottom ? point.y - (size.y - insets.bottom) : 0;
        pending.phase = 'rechecking'; pending.expected = 1;
        binding.map.panBy([dx, dy], { animate: !reducedMotion() });
    };
    const listen = (current: SearchBinding, on: boolean) => {
        const method = on ? 'on' : 'off';
        current.map[method]('movestart', moveStarted); current.map[method]('moveend', moveEnded);
        const container = current.map.getContainer(), dom = on ? 'addEventListener' : 'removeEventListener';
        for (const type of ['pointerdown', 'wheel', 'keydown']) container[dom](type, interrupted, { capture: true, passive: true } as AddEventListenerOptions);
    };

    // Move so the point is in view, framing the summit when it is near.
    // Returns false when the point was already visible and nothing moved.
    const bring = (current: SearchBinding, target: SearchPoint): boolean => {
        const { map, L } = current;
        const rect = mapRect(current);
        if (!rect) return false;
        const size = map.getSize(), insets = insetsFor(rect);
        if (insideInsets(map.latLngToContainerPoint([target.lat, target.lon]), size, insets)) return false;
        const animate = !reducedMotion();
        const topLeft: [number, number] = [insets.left, insets.top], bottomRight: [number, number] = [insets.right, insets.bottom];
        const zoomNow = map.getZoom();
        const bounds = summit ? L.latLngBounds([target.lat, target.lon], [summit.lat, summit.lon]) : null;
        const fit = bounds ? map.getBoundsZoom(bounds, false, [insets.left + insets.right, insets.top + insets.bottom]) : -Infinity;
        const plan = searchZoom(fit, zoomNow);
        const options = { paddingTopLeft: topLeft, paddingBottomRight: bottomRight, maxZoom: plan.zoom, animate, duration: 0.75 };
        if (plan.frame && bounds) {
            if (animate) map.flyToBounds(bounds, options); else map.fitBounds(bounds, options);
            return true;
        }
        // Center the point in the visible area rather than the whole map.
        const offset: [number, number] = [(insets.left - insets.right) / 2, (insets.top - insets.bottom) / 2];
        const projected = map.project([target.lat, target.lon], plan.zoom);
        const center = map.unproject([projected.x - offset[0], projected.y - offset[1]], plan.zoom);
        if (animate) map.flyTo(center, plan.zoom, { duration: 0.75 }); else map.setView(center, plan.zoom, { animate: false });
        return true;
    };

    const terrainInsets = () => {
        const frame = doc.getElementById('bpb-terrain-frame');
        const box = frame?.getBoundingClientRect();
        return box && box.width && box.height ? insetsFor(rectOf(box)) : null;
    };
    const go = (target: SearchPoint, requestId: number) => {
        if (!binding && !terrainReady) { reply({ requestId, outcome: 'loading' }); return; }
        pin = target; generation++; cancelPending(); menu.close();
        // Stop an earlier search's flight first. Its moveend fires now, while
        // nothing is pending, rather than being credited to this search.
        try { binding?.map.stop?.(); } catch { /* Nothing was moving. */ }
        terrain('searchPin', { coordinates: [target.lon, target.lat], summit: summit ? [summit.lon, summit.lat] : null, focus: terrainReady, padding: terrainReady ? terrainInsets() : null });
        if (terrainReady || !binding) { reply({ requestId, outcome: 'moved' }); return; }
        placeMarker();
        let moved = false;
        const owner = generation;
        // The move's own movestart is expected; any later one is the user's.
        pending = { generation: owner, expected: 1, phase: 'moving', timer: win.setTimeout(() => { if (pending?.generation === owner) cancelPending(); }, MOVE_TIMEOUT_MS) };
        try { moved = bring(binding, target); } catch (error) { console.warn('Better Peakbagger: search could not move the map', error); cancelPending(); }
        if (!moved && pending?.generation === owner) finish(owner);
        reply({ requestId, outcome: moved ? 'moved' : 'shown' });
    };
    const clear = () => {
        generation++; cancelPending();
        pin = null; marker?.remove(); marker = null;
        // Always, so a pin planted in the 3D relay by anything else goes too.
        terrain('searchPin', { coordinates: null, focus: false, padding: null });
        reply();
    };

    const handle = (event: MessageEvent) => {
        const data = event.data;
        if (disposed || event.source !== win || event.origin !== win.location.origin || data?.__bpbMapSearch !== true || data.dir !== 'toPage') return;
        if (data.type === 'hello') reply();
        else if (data.type === 'clear') clear();
        else if (data.type === 'go') {
            // The isolated view's click or Enter is a trusted event this
            // world also sees; a page script's post is not.
            if (!trustedGo()) return;
            const target = validPoint(data.latitude, data.longitude);
            const requestId = Number.isSafeInteger(data.requestId) ? data.requestId : 0;
            if (target) go({ lat: target.lat, lon: target.lon }, requestId);
        }
    };
    win.addEventListener('message', handle);

    const detach = () => {
        cancelPending();
        if (binding) listen(binding, false);
        try { marker?.remove(); } catch { /* The old map is gone. */ }
        marker = null; binding = null; reply();
    };
    return {
        get pin() { return pin; },
        returnFocus: trigger,
        // A Leaflet map became the owner's binding: re-add the pin there.
        attach(next: SearchBinding) {
            if (disposed) return;
            if (binding) listen(binding, false);
            cancelPending(); marker = null; binding = next; listen(next, true);
            placeMarker(); reply();
        },
        detach,
        setTerrainReady(ready: boolean) { terrainReady = ready; if (ready) cancelPending(); reply(); },
        dispose() {
            if (disposed) return;
            try { binding?.map.getPane(SEARCH_PANE)?.remove(); } catch { /* The map is gone. */ }
            detach(); disposed = true;
            if (pin) terrain('searchPin', { coordinates: null, focus: false, padding: null });
            pin = null; win.removeEventListener('message', handle);
            win.removeEventListener('click', gesture, true); win.removeEventListener('keydown', gesture, true);
        },
    };
}

// The summit is the peak map's own center, published on the slot by the owner.
function readSummit(slot: HTMLElement): SearchPoint | null {
    return validPoint(Number(slot.dataset.bpbSummitLat), Number(slot.dataset.bpbSummitLon));
}
