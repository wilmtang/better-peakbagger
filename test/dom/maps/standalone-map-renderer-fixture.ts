/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The DOM tier does not exercise WebGL. This fixture supplies only the
// camera and events needed to verify point-to-weather ownership in the UI.
type Pair = [number, number];
type Detail = Record<string, unknown>;
type Listener = (detail: Detail) => void;

export const setWorkerUrl = () => {};
export const addProtocol = () => {};
export const removeProtocol = () => {};
export class GPUInitializationError extends Error {}
export class ScaleControl {}
export class Marker {
    private readonly element: HTMLElement;
    private point: Pair = [0, 0];
    constructor({ element }: { element: HTMLElement }) { this.element = element; }
    getElement() { return this.element; }
    setLngLat(point: Pair) { this.point = point; return this; }
    getLngLat() { return { lng: this.point[0], lat: this.point[1] }; }
    addTo(map: FixtureMap) { map.getContainer().append(this.getElement()); return this; }
    remove() { this.getElement().remove(); }
}

class FixtureMap {
    private readonly canvas = document.createElement('canvas');
    private readonly events = new Map<string, Set<Listener>>();
    private readonly sources = new Map<string, { setData(): void }>();
    private readonly layers = new Set<string>();
    private readonly container: HTMLElement;
    private center: Pair;
    private zoom: number;
    readonly touchZoomRotate = { disableRotation() {} };
    readonly keyboard = this.touchZoomRotate;
    isMoving() { return false; }
    readonly style = { tileManagers: {} as Record<string, { getIds(): string[]; getRenderableIds(): string[] }> };

    constructor({ container, center, zoom }: { container: HTMLElement; center: Pair; zoom: number }) {
        this.container = container; this.center = center; this.zoom = zoom;
        this.canvas.tabIndex = 0; this.canvas.className = 'maplibregl-canvas';
        this.canvas.style.cssText = 'width:100%;height:100%;display:block';
        container.append(this.canvas);
        this.canvas.addEventListener('contextmenu', event => {
            event.preventDefault();
            const rect = this.canvas.getBoundingClientRect();
            this.emit('contextmenu', { originalEvent: event, point: { x: event.clientX - rect.left, y: event.clientY - rect.top } });
        });
        queueMicrotask(() => this.emit('load'));
    }
    on(event: string, fn: Listener) {
        const listeners = this.events.get(event) ?? new Set<Listener>();
        listeners.add(fn); this.events.set(event, listeners);
    }
    once(event: string, fn: Listener) {
        const listener: Listener = detail => { this.off(event, listener); fn(detail); };
        this.on(event, listener);
    }
    off(event: string, fn: Listener) { this.events.get(event)?.delete(fn); }
    emit(event: string, detail: Detail = {}) { this.events.get(event)?.forEach(fn => fn(detail)); }
    addSource(id: string, source: { type: string }) {
        this.sources.set(id, { setData() {} });
        if (source.type === 'raster') {
            this.style.tileManagers[id] = { getIds: () => ['tile'], getRenderableIds: () => ['tile'] };
            queueMicrotask(() => this.emit('render'));
        }
    }
    getSource(id: string) { return this.sources.get(id); }
    removeSource(id: string) { this.sources.delete(id); delete this.style.tileManagers[id]; }
    addLayer({ id }: { id: string }) { this.layers.add(id); }
    getLayer(id: string) { return this.layers.has(id); }
    removeLayer(id: string) { this.layers.delete(id); }
    addControl() {}
    getBounds() {
        const [x, y] = this.center;
        return { getWest: () => x - .08, getEast: () => x + .08, getSouth: () => y - .08, getNorth: () => y + .08 };
    }
    getCenter() { return { lng: this.center[0], lat: this.center[1] }; }
    getZoom() { return this.zoom; }
    getBearing() { return 0; }
    getPitch() { return 0; }
    getTerrain() { return null; }
    getCanvas() { return this.canvas; }
    getContainer() { return this.container; }
    resize() {}
    unproject([x, y]: Pair) { return { lng: this.center[0] + (x - 150) / 10000, lat: this.center[1] - (y - 150) / 10000 }; }
    project([lng, lat]: Pair) { return { x: (lng - this.center[0]) * 10000 + 150, y: (this.center[1] - lat) * 10000 + 150 }; }
    jumpTo({ center = this.center, zoom = this.zoom }: { center?: Pair; zoom?: number }, options?: Detail) {
        this.emit('movestart', options); this.center = center; this.zoom = zoom; this.emit('zoom'); this.emit('moveend');
    }
    stop() {}
    remove() { this.canvas.remove(); }
}

export { FixtureMap as Map };
