// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SlopeProvider } from '../settings/settings-schema.ts';
import { mapLayerNeedsZoom } from './map-layer-control.ts';
import { OVERLAY_MAX_TILE_ZOOM, SLOPE_PROVIDERS } from './map-overlay-providers.ts';

// Stats for nerds: one map's current zoom, renderer and slope shading. The
// native owner, the 3D host and the standalone page share this panel. It only
// reads. Nothing here may start a request, move a map or save anything.

const UNKNOWN = '—';
export type StatsRenderer = 'Leaflet' | 'Leaflet + MapLibre' | 'MapLibre' | 'MapLibre · 3D' | 'Google Maps' | 'Bing Maps';
export interface SlopeStats {
    source: SlopeProvider | null;
    enabled: boolean;
    opacity: number;
    covered: boolean;
    status: { pending?: boolean; error?: boolean; partial?: boolean; uncovered?: boolean; retryAt?: number };
}
/** Null is a reading that has not arrived. Undefined is one this map does not have. */
export interface MapStatsReading {
    renderer: StatsRenderer | null;
    /** On BPB's 256 px scale, unless `native` marks a basemap with its own scale. */
    zoom: number | null;
    native?: boolean;
    camera?: number | null;
    pitch?: number | null;
    bearing?: number | null;
    width: number | null;
    height: number | null;
    /** Null when this basemap cannot show slope shading. */
    slope: SlopeStats | null;
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const decimals = (value: number | null | undefined) => finite(value) ? value.toFixed(2).replace(/^-(0\.00)$/, '$1') : UNKNOWN;
export const statsZoomLabel = ({ zoom, native }: Pick<MapStatsReading, 'zoom' | 'native'>) => `${native ? 'Native zoom' : 'Zoom'} ${decimals(zoom)}`;

// The same order as the Overlays row. Active means enabled and eligible with no
// reported problem. It does not certify that every tile is on screen.
export function slopeStatsStatus(slope: SlopeStats, zoom: number | null, now = Date.now()): string {
    const { status } = slope;
    if (!slope.covered) return 'Outside coverage';
    if (!slope.enabled) return 'Off';
    if (slope.opacity <= 0) return 'Hidden at 0%';
    if (!finite(zoom)) return UNKNOWN;
    if (mapLayerNeedsZoom('slope', zoom)) return 'Zoom in';
    if (status.pending || !slope.source && !status.error) return 'Loading';
    if (status.error) return (status.retryAt ?? 0) > now ? 'Service busy' : status.partial ? 'Partial' : 'Unavailable';
    return status.uncovered ? 'Outside coverage' : status.partial ? 'Partial' : `Active · ${slope.opacity}%`;
}

const ROWS = ['renderer', 'camera', 'angle', 'size', 'source', 'status', 'tiles'] as const;
type RowId = typeof ROWS[number];
const LABELS: Record<RowId, string> = { renderer: 'Renderer', camera: 'Camera zoom', angle: 'Pitch / bearing', size: 'Map size',
    source: 'Slope source', status: 'Slope status', tiles: 'Slope tiles' };
const ENLARGED = `Zooming past ${OVERLAY_MAX_TILE_ZOOM} enlarges the shading without adding terrain detail.`;
const BLOCKED = 'Slope unavailable on this map';

export function describeMapStats(reading: MapStatsReading, now = Date.now()) {
    const { zoom, slope } = reading;
    const rows: Partial<Record<RowId, string>> = {
        renderer: reading.renderer ?? UNKNOWN,
        size: finite(reading.width) && finite(reading.height) ? `${reading.width.toLocaleString()} × ${reading.height.toLocaleString()} px` : UNKNOWN,
    };
    if (reading.camera !== undefined) rows.camera = decimals(reading.camera);
    if (reading.pitch !== undefined || reading.bearing !== undefined) {
        const angle = (value: number | null | undefined) => finite(value) ? `${Math.round(value) % 360}°` : UNKNOWN;
        rows.angle = `${angle(reading.pitch)} / ${angle(finite(reading.bearing) ? (reading.bearing % 360 + 360) % 360 : null)}`;
    }
    let note = BLOCKED;
    if (slope) {
        const status = slopeStatsStatus(slope, zoom, now);
        rows.source = slope.source ? SLOPE_PROVIDERS[slope.source].name : UNKNOWN;
        rows.status = status; rows.tiles = `Up to zoom ${OVERLAY_MAX_TILE_ZOOM}`;
        const shown = status === 'Loading' || status === 'Partial' || status.startsWith('Active');
        note = shown && finite(zoom) && zoom > OVERLAY_MAX_TILE_ZOOM ? ENLARGED : '';
    }
    return { label: reading.native ? 'Native zoom' : 'Map zoom', zoom: decimals(zoom), rows, note };
}

export interface StatsBox { left: number; top: number; right: number; bottom: number }
interface Spot { side: 'left' | 'right'; inset: number; top: number }
interface Size { width: number; height: number }
const EDGE = 8, GAP = 6, COLUMN = 80, ROOMY = 120, MIN_BODY = 72, MIN_WIDTH = 200, MAX_SHARE = .5;
const overlaps = (a: StatsBox, b: StatsBox, gap = 0) => a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
const boxAt = (area: StatsBox, spot: Spot, size: Size): StatsBox => {
    // Whole pixels on the anchored edge, so a narrower panel keeps its buttons in place.
    const left = spot.side === 'left' ? Math.ceil(area.left + spot.inset) : Math.floor(area.right - spot.inset) - size.width, top = area.top + spot.top;
    return { left, top, right: left + size.width, bottom: top + size.height };
};
const inside = (area: StatsBox, box: StatsBox) => box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom;
const isFree = (area: StatsBox, spot: Spot, size: Size, obstacles: readonly StatsBox[]) => {
    const box = boxAt(area, spot, size);
    return inside(area, box) && !obstacles.some(other => overlaps(box, other));
};

/** The first corner with room, upper right first. Each slides along its edge past the controls there. */
export function findStatsSpot(area: StatsBox, size: Size, obstacles: readonly StatsBox[]): Spot | null {
    const near = obstacles.filter(box => overlaps(box, area));
    for (const vertical of ['top', 'bottom'] as const) for (const side of ['right', 'left'] as const) {
        // A narrow column of buttons can be passed sideways as well.
        const columns = near.filter(box => box.right - box.left <= COLUMN && (side === 'left' ? box.left - area.left : area.right - box.right) <= COLUMN / 2)
            .map(box => (side === 'left' ? box.right - area.left : area.right - box.left) + GAP);
        for (const inset of [EDGE, ...columns.length ? [Math.max(EDGE, ...columns)] : []]) {
            const spot: Spot = { side, inset, top: vertical === 'top' ? EDGE : area.bottom - area.top - size.height - EDGE };
            for (let step = 0; step <= near.length; step++) {
                const box = boxAt(area, spot, size), hit = near.find(other => overlaps(box, other));
                if (!inside(area, box)) break;
                if (!hit) return spot;
                spot.top = vertical === 'top' ? hit.bottom - area.top + GAP : hit.top - area.top - GAP - size.height;
            }
        }
    }
    return null;
}

interface MapStatsOptions {
    window: Window;
    /** Where the panel mounts. */
    host: () => HTMLElement;
    read: () => MapStatsReading;
    /** The map in client coordinates, or null while no map is on screen. */
    area: () => StatsBox | null;
    obstacles: () => readonly StatsBox[];
    /** An open point panel. It wins where the two overlap. */
    cover?: () => StatsBox | null;
    /** Subscribes to this map's movement while Stats is open. */
    watch: (update: () => void) => () => void;
    focusMap: () => void;
    /** Whether this is the map itself, which a 2D/3D switch can replace before Stats closes. */
    isMap?: (target: HTMLElement) => boolean;
    onToggle?: (open: boolean) => void;
}

let serial = 0;
export function createMapStats(options: MapStatsOptions) {
    const win = options.window as Window & typeof globalThis, doc = win.document;
    const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
        const element = doc.createElement(tag);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
    };
    const iconButton = (path: string) => {
        const button = node('button', 'bpb-map-stats-button'); button.type = 'button';
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'), shape = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        svg.setAttribute('viewBox', '0 0 12 12'); svg.setAttribute('aria-hidden', 'true');
        shape.setAttribute('d', path); shape.setAttribute('fill', 'none'); shape.setAttribute('stroke', 'currentColor'); shape.setAttribute('stroke-width', '1.5');
        svg.append(shape); button.append(svg);
        return button;
    };
    const element = node('section', 'bpb-map-stats');
    element.style.left = element.style.top = '0px';
    element.setAttribute('role', 'region'); element.setAttribute('aria-label', 'Stats for nerds');
    const header = node('div', 'bpb-map-stats-header'), title = node('span', 'bpb-map-stats-zoom');
    const label = node('span'), zoom = node('strong');
    title.append(label, ' ', zoom);
    const disclosure = iconButton('m2 4 4 4 4-4'), dismiss = iconButton('m2.5 2.5 7 7m0-7-7 7');
    dismiss.setAttribute('aria-label', 'Close stats');
    // Together, so a very narrow map wraps both buttons under the zoom.
    const actions = node('div', 'bpb-map-stats-actions'); actions.append(disclosure, dismiss);
    header.append(title, actions);
    const body = node('div', 'bpb-map-stats-body'); body.id = `bpb-map-stats-${++serial}-${Math.random().toString(36).slice(2)}`;
    disclosure.setAttribute('aria-controls', body.id);
    const list = node('dl'), note = node('p');
    const rows = new Map<RowId, { row: HTMLDivElement; value: HTMLElement }>();
    for (const id of ROWS) {
        const row = node('div'), value = node('dd'); row.dataset.stat = id;
        row.append(node('dt', '', LABELS[id]), value); list.append(row); rows.set(id, { row, value });
    }
    body.append(list, note); element.append(header, body);

    let open = false, disposed = false, frame = 0, expanded: boolean | null = null, spot: Spot | null = null;
    let busyTimer = 0;
    let returnFocus: HTMLElement | null = null, unwatch: (() => void) | null = null, observer: ResizeObserver | null = null;
    const setText = (target: HTMLElement, text: string) => { if (target.textContent !== text) target.textContent = text; };
    const paint = () => {
        const reading = options.read(), view = describeMapStats(reading);
        // A provider's deadline passes without any event of its own.
        win.clearTimeout(busyTimer);
        const wait = (reading.slope?.status.retryAt ?? 0) - Date.now();
        if (wait > 0) busyTimer = win.setTimeout(update, Math.min(wait + 1, 86400000));
        setText(label, view.label); setText(zoom, view.zoom); setText(note, view.note); note.hidden = !view.note;
        for (const [id, { row, value }] of rows) {
            const text = view.rows[id];
            row.hidden = text === undefined;
            if (text !== undefined) setText(value, text);
        }
    };
    const setExpanded = (value: boolean) => {
        body.hidden = !value; element.dataset.compact = String(!value);
        disclosure.setAttribute('aria-expanded', String(value));
        disclosure.setAttribute('aria-label', value ? 'Collapse stats' : 'Expand stats');
    };
    const measure = (): Size => { const box = element.getBoundingClientRect(); return { width: box.width, height: box.height }; };
    // Nowhere is free, so stay inside the map and cover as little as that allows.
    const clampSpot = (area: StatsBox, size: Size): Spot => ({ side: spot?.side ?? 'right',
        inset: Math.max(0, Math.min(spot?.inset ?? EDGE, Math.floor(area.right - area.left - size.width))),
        top: Math.max(0, Math.min(spot?.top ?? EDGE, area.bottom - area.top - size.height)) });
    // The whole panel beside the controls, else a scrolling body under a visible
    // header, trying a narrower panel before covering a column of buttons.
    const fitExpanded = (area: StatsBox, full: Size, obstacles: readonly StatsBox[]): Spot => {
        const width = area.right - area.left, head = full.height - body.getBoundingClientRect().height;
        const bound = (at: Spot, size: Size) => {
            const box = boxAt(area, at, size);
            const floor = Math.min(area.bottom - EDGE, ...obstacles.filter(other => other.top >= box.top + head && other.left < box.right && other.right > box.left).map(other => other.top - GAP));
            return floor - box.top - head;
        };
        if (spot && isFree(area, spot, { width: full.width, height: head }, obstacles)) {
            const room = bound(spot, full);
            if (room >= ROOMY) { body.style.maxHeight = `${room}px`; return spot; }
        }
        const columns = obstacles.filter(box => overlaps(box, area) && box.right - box.left <= COLUMN).map(box => box.right - box.left);
        const beside = width - EDGE * 2 - GAP - Math.max(0, ...columns) - EDGE;
        const limits = [width - EDGE * 2, ...columns.length && beside >= MIN_WIDTH ? [beside] : []];
        for (const limit of limits) {
            element.style.maxWidth = `${limit}px`;
            const whole = findStatsSpot(area, measure(), obstacles);
            if (whole) return whole;
        }
        for (const limit of limits) {
            element.style.maxWidth = `${limit}px`;
            const size = measure();
            const least = findStatsSpot(area, { width: size.width, height: head + MIN_BODY }, obstacles);
            if (least) { body.style.maxHeight = `${bound(least, size)}px`; return least; }
        }
        element.style.maxWidth = `${width - EDGE * 2}px`;
        body.style.maxHeight = `${Math.max(0, area.bottom - area.top - EDGE * 2 - head)}px`;
        return clampSpot(area, measure());
    };
    const place = () => {
        if (!open) return;
        const area = options.area();
        element.hidden = !area;
        if (!area) return;
        const height = area.bottom - area.top, obstacles = options.obstacles(), scrolled = body.scrollTop;
        element.style.maxWidth = `${Math.max(0, area.right - area.left - EDGE * 2)}px`;
        body.style.maxHeight = '';
        if (expanded === null) {
            setExpanded(true);
            const full = measure();
            spot = findStatsSpot(area, full, obstacles);
            // A small map keeps its room until the user asks for the rest.
            expanded = !!spot && full.width * full.height <= (area.right - area.left) * height * MAX_SHARE;
            if (!expanded) spot = null;
        }
        setExpanded(expanded);
        const size = measure();
        // Values change under a fixed panel. It moves only when it would cover something.
        if (!spot || !isFree(area, spot, size, obstacles)) spot = expanded ? fitExpanded(area, size, obstacles) : findStatsSpot(area, size, obstacles) ?? clampSpot(area, size);
        const box = boxAt(area, spot, measure()), cover = options.cover?.() ?? null;
        // The containing block varies: the dark theme positions the page's body. The panel's own box gives its origin.
        const now = element.getBoundingClientRect(), left = now.left - parseFloat(element.style.left), top = now.top - parseFloat(element.style.top);
        element.style.left = `${box.left - left}px`; element.style.top = `${Math.round(box.top - top)}px`;
        element.style.visibility = cover && overlaps(box, cover) ? 'hidden' : '';
        // Measuring at full height scrolls the body back to its top.
        if (body.scrollTop !== scrolled) body.scrollTop = scrolled;
    };
    const update = () => {
        // A hidden page runs no animation frames, so the pending one waits for it.
        if (!open || frame) return;
        frame = win.requestAnimationFrame(() => { frame = 0; if (open) paint(); });
    };
    const rebind = () => {
        if (!open) return;
        unwatch?.(); unwatch = options.watch(update);
        update(); place();
    };
    const close = () => {
        if (!open) return;
        const focused = element.contains(doc.activeElement);
        open = false; win.cancelAnimationFrame(frame); frame = 0; win.clearTimeout(busyTimer);
        unwatch?.(); unwatch = null; observer?.disconnect(); observer = null;
        element.remove(); expanded = null; spot = null;
        const target = returnFocus; returnFocus = null;
        if (focused) { if (target?.isConnected && !target.closest('[hidden], [inert]')) target.focus({ preventScroll: true }); else options.focusMap(); }
        options.onToggle?.(false);
    };
    disclosure.addEventListener('click', () => { expanded = !expanded; place(); });
    dismiss.addEventListener('click', close);
    /** Closes on an unclaimed Escape and claims it, so the same press cannot also leave 3D. */
    const escape = (event: KeyboardEvent) => {
        if (!open || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
            || (event.target as Element | null)?.closest?.('select, input, textarea, [contenteditable]:not([contenteditable="false" i]), [role="combobox"]')) return false;
        event.preventDefault(); close();
        return true;
    };
    element.addEventListener('keydown', escape);
    return {
        element, close, place, rebind, update, escape,
        isOpen: () => open,
        /** The panel in client coordinates, for code that keeps other things clear of it. */
        box: () => open && !element.hidden ? element.getBoundingClientRect() : null,
        open({ focus = false, returnTo = null }: { focus?: boolean; returnTo?: HTMLElement | null } = {}) {
            if (open || disposed) return;
            open = true; returnFocus = returnTo && !options.isMap?.(returnTo) ? returnTo : null;
            options.host().append(element);
            paint(); place();
            unwatch = options.watch(update);
            if (win.ResizeObserver) { observer = new win.ResizeObserver(place); observer.observe(element); }
            if (focus) disclosure.focus({ preventScroll: true });
            options.onToggle?.(true);
        },
        dispose() { close(); disposed = true; },
    };
}
