// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElevationClient } from './map-elevation.ts';
import { units } from '../ui/units.ts';
import { readPeakUnitSystem } from '../peakbagger/peak-units.ts';
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { createStableText } from '../ui/stable-text.ts';

import { createInspectionLayers, inspectionContext, subscribeLayerInspection } from './map-layer-inspection.ts';
import type { InspectionPoint, InspectableMapLayer, LayerReading } from './map-layer-inspection.ts';
import { prepareMapPointReadings, type ElevationReader } from './map-point-readings.ts';

export function readMapPoint(data: unknown): InspectionPoint | null {
    if (!data || typeof data !== 'object') return null;
    const value = data as Record<string, unknown>;
    if (['latitude', 'longitude', 'x', 'y'].some(key => typeof value[key] !== 'number')) return null;
    return validateMapPoint(value as unknown as InspectionPoint);
}
function validateMapPoint(data: InspectionPoint) {
    if (!data || !Number.isFinite(data.latitude) || Math.abs(data.latitude) > 90
        || !Number.isFinite(data.longitude) || Math.abs(data.longitude) > 180
        || !Number.isFinite(data.x) || !Number.isFinite(data.y)) return null;
    return { latitude: data.latitude, longitude: data.longitude, x: data.x, y: data.y };
}

interface MenuOptions {
    window?: Window;
    client?: ElevationReader;
    layers?: InspectableMapLayer[];
    /** The map's own Stats for nerds. Its zoom is on the button before anything loads. */
    stats?: MenuStats;
}
export interface MenuStats {
    label(): string;
    isOpen(): boolean;
    open(how: { focus: boolean; returnTo: HTMLElement | null }): void;
    close(): void;
    /** The menu opened or closed, so a panel it overlaps can step aside. */
    menuChanged(): void;
}
let serial = 0;
export function createMapLocationMenu({ window: win = window, client = createElevationClient({ document: win.document }),
    layers = createInspectionLayers(globalThis.fetch?.bind(globalThis)), stats }: MenuOptions = {}) {
    const doc = win.document;
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
        const node = doc.createElement(tag); node.className = className;
        if (text) node.textContent = text; return node;
    };
    // Keep the existing ID so weather's action remains discoverable to callers.
    const menu = element('div', 'bpb-map-location-menu'); menu.id = 'bpb-peak-weather-menu';
    menu.hidden = true; menu.tabIndex = -1; menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', 'Map location');
    const reading = element('div', 'bpb-map-location-reading');
    const label = element('div', 'bpb-map-location-label', 'Elevation');
    const value = element('div', 'bpb-map-location-value');
    const alternative = element('div', 'bpb-map-location-alternative');
    const valueText = createStableText(value), alternativeText = createStableText(alternative);
    valueText.reserve(['Loading…', 'Unavailable', '≈ −39,370 ft']);
    alternativeText.reserve(['Checking data…', 'Try again later', 'Try another point', '−12,000 m']);
    reading.setAttribute('role', 'status'); reading.setAttribute('aria-live', 'polite'); reading.setAttribute('aria-atomic', 'true');
    reading.append(label, value, alternative);
    const coordinates = element('div', 'bpb-weather-menu-coordinates'); coordinates.setAttribute('aria-label', 'Coordinates');
    const note = element('div', 'bpb-map-location-source', 'Terrain estimate · Mapterhorn');
    note.title = 'Elevation is approximate. Terrain grids can smooth over summits, cliffs and ridges.';
    const action = element('button', 'bpb-map-location-weather', 'Forecast and archive for this location');
    action.type = 'button'; action.hidden = true;
    // Places a layer can take the user, ahead of every other action.
    const layerActions = element('div', 'bpb-map-location-actions'); layerActions.hidden = true;
    const paintActions = (host: HTMLElement, answer: LayerReading | null) => {
        const items = (answer?.links || []).map(link => {
            const anchor = element('a', 'bpb-map-location-link'); anchor.href = link.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
            anchor.title = `Opens ${new URL(link.href).hostname} in a new tab`;
            anchor.setAttribute('aria-label', `${link.title}: ${link.name}, ${link.detail.replace(/\.$/, '')}${link.source ? `, ${link.source}` : ''}. Opens in a new tab.`);
            const title = element('span', 'bpb-map-location-link-title', link.title), arrow = element('span', '', '↗'); arrow.setAttribute('aria-hidden', 'true'); title.append(arrow);
            const detail = element('span', 'bpb-map-location-link-detail');
            if (link.color) { const swatch = element('i', ''); swatch.style.backgroundColor = link.color; swatch.setAttribute('aria-hidden', 'true'); detail.append(swatch); }
            detail.append(element('span', '', link.detail));
            anchor.append(title, element('span', 'bpb-map-location-link-name', link.name), detail);
            if (link.source) anchor.append(element('span', 'bpb-map-location-link-source', link.source));
            return anchor;
        });
        // Once a loading answer has reserved its space, a shorter one keeps it.
        if (!answer) host.dataset.held = '';
        host.dataset.state = answer ? items.length ? 'links' : 'none' : 'loading';
        host.replaceChildren(...items.length ? items : [element('p', '', answer ? answer.value : `Loading ${host.dataset.label!.toLowerCase()}…`)]);
    };
    const layerReadings = element('dl', 'bpb-map-location-layers'); layerReadings.hidden = true;
    const statsButton = element('button', 'bpb-map-location-stats'), statsZoom = element('span', 'bpb-map-location-zoom');
    statsButton.type = 'button'; statsButton.setAttribute('aria-label', 'Stats for nerds');
    statsZoom.id = `bpb-map-location-zoom-${++serial}-${Math.random().toString(36).slice(2)}`;
    statsButton.setAttribute('aria-describedby', statsZoom.id);
    statsButton.append(element('span', '', 'Stats for nerds'), statsZoom);
    menu.append(reading, coordinates, note, layerReadings, layerActions, action); if (stats) menu.append(statsButton);
    doc.body.append(menu);
    let selected: InspectionPoint | null = null, returnFocus: HTMLElement | null = null, controller: AbortController | null = null, meters: number | null = null;
    let preference = Schema.clean({}), state = 'loading', disposed = false;
    const paintStats = () => {
        if (!stats || menu.hidden) return;
        const zoomLabel = stats.label();
        if (statsZoom.textContent !== zoomLabel) statsZoom.textContent = zoomLabel;
        statsButton.setAttribute('aria-pressed', String(stats.isOpen()));
    };
    const links = () => [...layerActions.querySelectorAll<HTMLElement>('a')];
    const weatherCard = () => doc.getElementById('bpb-peak-weather');
    const updateWeather = () => {
        const card = weatherCard();
        const hadFocus = doc.activeElement === action;
        action.hidden = !card || card.hidden || !card.dataset.bpbMapWeather;
        action.disabled = card?.dataset.bpbMapWeather !== 'ready';
        action.title = action.disabled ? 'Weather requests are temporarily limited. Try again after the cooldown.' : '';
        if (!menu.hidden && hadFocus && (action.hidden || action.disabled)) menu.focus({ preventScroll: true });
        if (!menu.hidden && !action.hidden && !action.disabled && doc.activeElement === menu) action.focus({ preventScroll: true });
    };
    const paint = () => {
        menu.dataset.state = state;
        if (state === 'ready' && meters !== null) {
            const system = units.resolveUnits(preference, () => readPeakUnitSystem(doc), 'elevation');
            const number = (targetSystem: string) => Math.round(targetSystem === 'imperial' ? units.feetFromMeters(meters!) : meters!).toLocaleString();
            const other = system === 'metric' ? 'imperial' : 'metric';
            valueText.set(`≈ ${number(system)} ${system === 'metric' ? 'm' : 'ft'}`);
            alternativeText.set(`${number(other)} ${other === 'metric' ? 'm' : 'ft'}`);
        } else {
            valueText.set(state === 'loading' ? 'Loading…' : 'Unavailable');
            alternativeText.set(state === 'loading' ? 'Checking data…' : state === 'limited' ? 'Try again later' : 'Try another point');
        }
    };
    const close = (restore = false) => {
        controller?.abort(); controller = null; selected = null;
        if (menu.hidden) return;
        menu.hidden = true; stats?.menuChanged();
        if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
    // `returnTo` is where Escape sends focus; it defaults to the map target.
    const show = (data: unknown, target: HTMLElement, returnTo: HTMLElement | null = null) => {
        const point = readMapPoint(data); if (!point || !target || disposed) return false;
        const rect = target.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom) return false;
        close(); selected = point; returnFocus = returnTo || target; state = 'loading'; meters = null;
        menu.dataset.keyboard = (data as Record<string, unknown>).keyboard === true ? 'true' : 'false';
        coordinates.textContent = `${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)}`;
        controller = new AbortController();
        const inspected = inspectionContext(doc, point), readings = prepareMapPointReadings(point, inspected, layers);
        layerReadings.replaceChildren(); layerReadings.hidden = readings.applicable.every(layer => layer.actions);
        layerActions.replaceChildren(); layerActions.hidden = !readings.applicable.some(layer => layer.actions);
        const actionHosts = new Map<InspectableMapLayer, HTMLElement>();
        const rows = new Map<InspectableMapLayer, { row: HTMLElement; result: HTMLElement; text: ReturnType<typeof createStableText> }>();
        for (const layer of readings.applicable) {
            if (layer.actions) {
                const host = element('div', 'bpb-map-location-action'); host.dataset.pointLayer = layer.id; host.dataset.label = layer.label;
                host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite');
                paintActions(host, layer.peek?.(point, inspected!) ?? null);
                layerActions.append(host); actionHosts.set(layer, host); continue;
            }
            const row = element('div', 'bpb-map-location-layer'); row.dataset.layer = layer.id;
            const name = element('dt', '', layer.label), result = element('dd', '', 'Loading…');
            const text = createStableText(result);
            // Reserve the bounded values before positioning.
            text.reserve(layer.id === 'land' ? ['Other federal', 'Local / district', 'No mapped parcel', 'No selected type', '8 land types', 'Unavailable', 'Loading…', 'Service busy']
                : ['394–787 in', 'Unavailable', 'Loading…', 'Service busy', '≈ 90.0°']);
            row.setAttribute('role', 'status'); row.setAttribute('aria-live', 'polite'); row.setAttribute('aria-atomic', 'true');
            row.append(name, result); layerReadings.append(row); rows.set(layer, { row, result, text });
        }
        updateWeather(); paint(); menu.hidden = false; paintStats();
        const size = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(8, Math.min(point.x, win.innerWidth - size.width - 8))}px`;
        menu.style.top = `${Math.max(8, Math.min(point.y, win.innerHeight - size.height - 8))}px`;
        (links()[0] ?? (action.hidden || action.disabled ? menu : action)).focus({ preventScroll: true });
        stats?.menuChanged();
        readings.start(client, controller.signal, {
            elevation(result) {
                meters = result.kind === 'ready' ? result.meters : null; state = result.kind; paint();
            },
            layer(layer, result) {
                const host = actionHosts.get(layer);
                if (host) {
                    // An answer shown at opening is the same one; keep its focus.
                    if (host.dataset.state !== 'loading') return;
                    paintActions(host, result);
                    if (doc.activeElement === menu) links()[0]?.focus({ preventScroll: true });
                    return;
                }
                const entry = rows.get(layer)!;
                entry.text.set(result.value); entry.row.title = result.detail;
                entry.result.setAttribute('aria-label', `${result.value}. ${result.detail}`);
            },
        });
        return true;
    };
    const outside = (event: Event) => { if (!event.target || !('nodeType' in event.target) || !menu.contains(event.target as Node)) close(); };
    const keyboard = (event: KeyboardEvent) => {
        if (menu.hidden) return;
        menu.dataset.keyboard = 'true';
        const buttons: HTMLElement[] = [...links(), ...action.hidden || action.disabled ? [] : [action], ...stats ? [statsButton] : []];
        const last = buttons.length - 1, at = buttons.findIndex(button => button === doc.activeElement);
        if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation(); close(true);
        } else if (event.key === 'Tab') {
            event.preventDefault(); event.stopPropagation();
            // Past either end, Tab leaves the dialog for the map or search that opened it.
            const next = buttons[at + (event.shiftKey ? -1 : 1)];
            if (next) next.focus({ preventScroll: true }); else close(true);
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && buttons.length) {
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
                : event.key === 'ArrowDown' ? at >= last ? 0 : at + 1 : at <= 0 ? last : at - 1;
            buttons[next].focus({ preventScroll: true });
        }
    };
    const dismiss = () => close();
    const unsubscribe = subscribeLayerInspection(doc, dismiss);
    action.addEventListener('click', () => {
        if (action.hidden || action.disabled || !selected) return;
        const point = selected; close(true);
        win.postMessage({ __bpbPeakWeather: true, type: 'select', ...point }, win.location.origin);
    });
    statsButton.addEventListener('click', event => {
        if (!stats) return;
        // A click without a pointer press came from the keyboard or a screen reader.
        const returnTo = returnFocus, focus = event.detail === 0;
        if (stats.isOpen()) { stats.close(); close(true); return; }
        close(true); stats.open({ focus, returnTo });
    });
    doc.addEventListener('bpb-map-weather-change', updateWeather);
    doc.addEventListener('bpb-map-menu-close', dismiss);
    doc.addEventListener('pointerdown', outside, true); doc.addEventListener('focusin', outside);
    doc.addEventListener('keydown', keyboard, true);
    win.addEventListener('blur', dismiss); win.addEventListener('scroll', outside, true); win.addEventListener('resize', dismiss);
    return { show, close, element: menu, refreshStats: paintStats,
        setUnits(settings: unknown) { preference = Schema.clean(settings); if (!menu.hidden) paint(); },
        dispose() {
            disposed = true; unsubscribe(); close(); client.clear(); menu.remove();
            doc.removeEventListener('bpb-map-weather-change', updateWeather); doc.removeEventListener('bpb-map-menu-close', dismiss);
            doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('focusin', outside); doc.removeEventListener('keydown', keyboard, true);
            win.removeEventListener('blur', dismiss); win.removeEventListener('scroll', outside, true); win.removeEventListener('resize', dismiss);
        },
    };
}
