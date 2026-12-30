// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { insetSelectArrow } from '../ui/select-arrow.ts';
import { opensIn } from './map-point-actions.ts';
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { createSlopeSourceRow, mountSlopeAccuracy } from './slope-accuracy.ts';
import { cellSummary, CELL_CLEAR, CELL_NO_CARRIERS, CELL_OUTSIDE } from './cell-coverage.ts';
import { createCarrierList, createCellNote, createCellSource, type CarrierList } from './cell-coverage-control.ts';
import { OVERLAY_MIN_ZOOM, SLOPE_MIN_ZOOM, SLOPE_PROVIDERS, SLOPE_SETTINGS_FAILED } from './map-overlay-providers.ts';
import { createWildfireList } from './wildfire-details.ts';
import { WILDFIRE_MIN_ZOOM, WILDFIRE_SOURCE } from './wildfire-core.ts';
import { SENTINEL_MIN_ZOOM } from './sentinel-core.ts';
import { STRAVA_PAGE_ACTION, STRAVA_SCALE } from './strava-heatmap.ts';
import { createStravaPicker, stravaLimitNote, type StravaPicker } from './strava-sport-picker.ts';
import { readStravaSports } from './strava-sports.ts';

import { registerLayerInspection, notifyLayerInspection } from './map-layer-inspection.ts';
import type { LayerControlModel, LayerLegendEntry } from './map-layer-inspection.ts';
import { EXPERIMENTAL_LAYERS } from '../settings/experimental-features.ts';
import { experimentalLayerName, markExperimental, mountExperimentalLayerNote } from '../ui/experimental-mark.ts';
import { CHEVRON, createOverlayList, createOverlayRow, overlayIcon, type OverlayRowElements } from './overlay-list.ts';
import { overlayWords } from './overlay-search.ts';

export const MAP_LAYER_LABELS: Record<string, string> = { sentinel: 'Sentinel-2', snow: 'Snow depth', slope: 'Slope angle', land: 'Public lands', snotel: 'SNOTEL stations', wildfire: 'Wildfires', avalanche: 'Avalanche forecasts', cell: 'Cell coverage', strava: 'Strava heatmap' };
export const LAND_GUIDANCE: Record<string, [string, string]> = {
    blm: ['BLM camping rules', 'https://www.blm.gov/programs/recreation/camping'],
    bc: ['BC Crown land rules', 'https://www2.gov.bc.ca/gov/content/industry/crown-land-water/crown-land/crown-land-uses'],
    ab: ['Alberta camping rules', 'https://www.alberta.ca/camping-on-public-land'],
};
const LABELS = MAP_LAYER_LABELS;
export const mapLayerNeedsZoom = (id: string, zoom: number) => id === 'sentinel' ? zoom < SENTINEL_MIN_ZOOM
    : id === 'snow' ? zoom < OVERLAY_MIN_ZOOM : id === 'wildfire' ? Math.round(zoom) < WILDFIRE_MIN_ZOOM
        : id === 'slope' ? Math.round(zoom) < SLOPE_MIN_ZOOM : ['land', 'cell', 'strava'].includes(id) && Math.round(zoom) < OVERLAY_MIN_ZOOM;

interface ControlOptions {
    document: Document; onToggle?: (id: string, enabled: boolean) => void; onOpacity?: (id: string, opacity: number) => void;
    onCommit?: () => void; onLandTypes?: (types: string[]) => void; onCarriers?: (carriers: string[]) => void; onStravaSports?: (sports: string[]) => void; onCapture?: (capture: string) => void;
    onRetry?: (id: string) => void; onOpen?: (open: boolean) => void; getFooterInset?: () => number;
}
interface Detail {
    sports: StravaPicker | null; fireList: ReturnType<typeof createWildfireList> | null; carriers: CarrierList | null; analysis: HTMLParagraphElement | null; detail: HTMLElement;
    slider: HTMLInputElement | null; output: HTMLOutputElement | null; capture: HTMLSelectElement | null;
    legend: HTMLDivElement; caption: HTMLDivElement; guidance: HTMLDivElement | null; place: { element: HTMLElement; text: HTMLElement; links: HTMLElement } | null; placeKey: string; types: HTMLDivElement | null;
    allTypes: HTMLInputElement | null; typeCount: HTMLSpanElement | null;
    typeRows: Map<string, {checkbox: HTMLInputElement; only: HTMLButtonElement}>;
    feedback: HTMLDivElement; status: HTMLSpanElement; retry: HTMLButtonElement;
    captureKey: string; guidanceKey: string; legendKey: string; typesKey: string; recovering?: boolean; reloading?: boolean;
}
// Presentation only. The owner supplies validated state and performs all I/O.
export function createMapLayerControl({ document: doc, onToggle = () => {}, onOpacity = () => {},
    onCommit = () => {}, onLandTypes = () => {}, onCarriers = () => {}, onStravaSports = () => {}, onCapture = () => {}, onRetry = () => {}, onOpen = () => {}, getFooterInset = () => 0 }: ControlOptions) {
    const win = doc.defaultView;
    if (!win) throw new Error('Layer control requires a live document');
    const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
        const element = doc.createElement(tag);
        if (tag === 'select' || tag === 'input') element.setAttribute('form', '');
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    };
    const element = node('div', 'bpb-map-layers');
    const trigger = node('button', 'bpb-layers-trigger', 'Overlays'); trigger.type = 'button';
    trigger.setAttribute('aria-expanded', 'false');
    const indicator = node('span', 'bpb-layers-indicator'); indicator.setAttribute('aria-hidden', 'true'); trigger.append(indicator);
    trigger.append(overlayIcon(doc, 'bpb-layers-caret', 12, CHEVRON));
    const panel = node('div', 'bpb-layers-panel'); panel.hidden = true;
    const id = `bpb-layers-${Math.random().toString(36).slice(2)}`;
    panel.id = id; trigger.setAttribute('aria-controls', id);
    const rows = new Map<string, OverlayRowElements>(), details = new Map<string, Detail>(), expanded = new Set<string>();
    // Basemap-level reason no overlay can draw, above the rows it disables.
    const note = node('p', 'bpb-layers-note'); note.hidden = true; note.id = `${id}-note`;
    const live = node('span', 'bpb-layers-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
    const slots = new Map<string, HTMLDivElement>();
    let removeAccuracy: (() => void) | undefined;
    const slopeProvider = createSlopeSourceRow(doc);
    let slotObserver: ResizeObserver | null = null;
    let open = false, rect: {left: number; top: number; bottom: number; width: number; height: number} | null = null;
    let model: LayerControlModel = {}, disposed = false, cooldownTimer: number | undefined, builtIn = { active: 0, failed: false };
    // Custom overlays share the list but report through their own owner.
    const paintTrigger = () => {
        const blocked = !!model.blocked, active = blocked ? 0 : builtIn.active + list.activeCustom();
        indicator.dataset.kind = builtIn.failed ? 'error' : active ? 'active' : 'off';
        const label = `Overlays${blocked ? ', unavailable on this basemap' : active ? `, ${active} active` : ''}${builtIn.failed ? ', overlay unavailable' : ''}`;
        if (trigger.getAttribute('aria-label') !== label) trigger.setAttribute('aria-label', label);
    };
    const list = createOverlayList({ document: doc, onRefresh: paintTrigger });
    list.mount(panel); list.scroller.prepend(note);
    const unregister = registerLayerInspection(doc, { at(point) {
        if (!rect || model.blocked || element.hidden || !element.isConnected || point.x + win.scrollX < rect.left
            || point.x + win.scrollX > rect.left + rect.width || point.y + win.scrollY < rect.top || point.y + win.scrollY > rect.bottom) return null;
        const state = Schema.mapOverlayState(model.state);
        for (const key of model.layersHeld ?? model.layersOff ?? []) state[key].enabled = false;
        return { state, landTypes: Schema.mapLandTypes(model.landTypes), carriers: Schema.mapCarriers(model.carriers),
            statuses: model.statuses || {}, zoom: model.zoom ?? 0, coverage: model.coverage || {}, avalanche: model.avalanche };
    } });
    let inspectionKey = '';
    const switchedOff = (key: string) => model.layersOff?.includes(key) === true;
    const showInfo: ((development: boolean) => void)[] = [];
    for (const key of Schema.MAP_OVERLAY_IDS) {
        const feature = EXPERIMENTAL_LAYERS[key];
        const row = createOverlayRow(doc); row.row.dataset.layer = key; row.name.textContent = LABELS[key];
        if (feature) markExperimental(row.name, feature);
        row.checkbox.setAttribute('aria-label', experimentalLayerName(LABELS[key], feature)); row.disclosure.setAttribute('aria-label', `Adjust ${LABELS[key]}`);
        // These say what they show, not how opaque they are.
        if (['snotel', 'wildfire', 'avalanche', 'cell'].includes(key)) { row.label.hidden = true; row.label.textContent = ''; }
        const detail = node('section', 'bpb-layers-detail'); detail.hidden = true;
        detail.dataset.overlay = key;
        detail.setAttribute('aria-label', `${LABELS[key]} settings`);
        if (key === 'slope') {
            detail.append(slopeProvider.element);
            // A blocked basemap has its own scale, so no zoom applies to it.
            removeAccuracy = mountSlopeAccuracy(slopeProvider.element, () => model.blocked ? undefined : model.zoom);
        }
        if (key === 'cell') {
            detail.append(createCellNote(doc));
        }
        // The answer and its link come before the controls that only style it.
        const place = key === 'avalanche' ? { element: node('div', 'bpb-layers-place'), text: node('p'), links: node('div', 'bpb-layers-place-links') } : null;
        if (place) { place.element.append(place.text, place.links); detail.append(place.element); }
        const carriers = key === 'cell' ? createCarrierList(doc, onCarriers) : null;
        if (carriers) detail.append(carriers.element);
        let slider: HTMLInputElement | null = null, output: HTMLOutputElement | null = null, capture: HTMLSelectElement | null = null;
        if (!['snotel', 'wildfire'].includes(key)) {
            const caption = node('label', 'bpb-layers-opacity'); caption.append(node('span', '', 'Opacity'));
            output = node('output'); caption.append(output);
            slider = node('input'); slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.step = '1';
            slider.id = `${id}-${key}`; slider.setAttribute('aria-label', `${LABELS[key]} opacity`); caption.htmlFor = slider.id;
            const ends = node('div', 'bpb-layers-opacity-ends'); ends.setAttribute('aria-hidden', 'true');
            ends.append(node('span', '', 'Clear'), node('span', '', 'Solid'));
            if (['land', 'strava'].includes(key)) {
                const line = node('div', 'bpb-layers-opacity-line'); line.append(caption, slider, output); detail.append(line);
            } else detail.append(caption, slider, ...(key === 'cell' ? [] : [ends]));
            slider.addEventListener('input', () => onOpacity(key, Number(slider!.value)));
            slider.addEventListener('change', () => onCommit());
        }
        if (key === 'sentinel') {
            capture = node('select'); insetSelectArrow(capture); capture.setAttribute('aria-label', 'Sentinel-2 capture');
            capture.addEventListener('change', () => {
                capture!.title = capture!.selectedOptions[0]?.title || '';
                onCapture(capture!.value);
            }); detail.append(capture);
        }
        let types: HTMLDivElement | null = null, allTypes: HTMLInputElement | null = null, typeCount: HTMLSpanElement | null = null;
        const typeRows = new Map<string, {checkbox: HTMLInputElement; only: HTMLButtonElement}>();
        if (key === 'land') {
            const group = node('fieldset', 'bpb-layers-land-types');
            const groupName = node('legend', 'bpb-layers-live', 'Land types'); group.append(groupName);
            const allRow = node('label', 'bpb-layers-land-all');
            allTypes = node('input'); allTypes.type = 'checkbox'; allTypes.setAttribute('aria-label', 'All land types');
            typeCount = node('span', 'bpb-layers-land-count');
            allRow.append(allTypes, doc.createTextNode('All types'), typeCount);
            types = node('div'); group.append(allRow, types); detail.append(group);
            allTypes.addEventListener('change', () => {
                const selected = new Set(Schema.mapLandTypes(model.landTypes));
                for (const type of typeRows.keys()) { if (allTypes!.checked) selected.add(type); else selected.delete(type); }
                onLandTypes([...selected]);
            });
        }
        const sports = key === 'strava' ? createStravaPicker(doc, picked => onStravaSports(picked)) : null;
        const fireList = key === 'wildfire' ? createWildfireList(doc) : null;
        if (fireList) detail.append(fireList.element);
        const analysis = key === 'snow' ? node('p', 'bpb-snow-depth-time') : null;
        if (analysis) detail.append(analysis);
        const legend = node('div', 'bpb-layers-legend'), caption = node('div', 'bpb-layers-legend-caption');
        const guidance = key === 'land' ? node('div', 'bpb-layers-guidance-links') : null;
        if (guidance) {
            const footer = node('div', 'bpb-layers-land-footer'), sources = node('details', 'bpb-layers-sources');
            sources.append(node('summary', '', 'Sources'), legend); footer.append(sources, guidance); detail.append(footer);
        } else if (key !== 'cell') detail.append(legend);
        const feedback = node('div', 'bpb-layers-feedback');
        const status = node('span'), action = node('span', 'bpb-layers-recovery');
        const retry = node('button', 'bpb-layers-retry', 'Retry'); retry.type = 'button'; retry.hidden = true;
        retry.addEventListener('click', () => {
            const current = model.statuses?.[key];
            if (model.coverage?.[key] === false || current?.pending || (current?.retryAt || 0) > Date.now() || current?.permission) return;
            // The answer is on another page, so there is no recovery to follow here.
            if (current?.stravaPage) { onRetry(key); return; }
            const recovery = details.get(key)!; recovery.recovering = true; recovery.reloading = retry.textContent === 'Reload';
            // Long errors can make a zoomed menu scroll. Shrinking feedback at
            // activation clamps that scroll and moves the focused action. Hold
            // its current space only for this focused recovery transaction.
            const height = recovery.feedback.getBoundingClientRect().height;
            if (height > 0) recovery.feedback.style.minHeight = `${height}px`;
            onRetry(key);
        });
        retry.addEventListener('blur', () => { const recovery = details.get(key)!; recovery.recovering = false; recovery.reloading = false; recovery.feedback.style.minHeight = ''; paint(); });
        action.append(retry); feedback.append(status, action);
        // Above the list, so a message never moves the sport under the pointer.
        if (sports) { detail.insertBefore(feedback, legend); detail.insertBefore(sports.element, legend); }
        else if (fireList) detail.insertBefore(feedback, fireList.element);
        else if (analysis) detail.insertBefore(feedback, analysis);
        else if (key === 'slope') {
            // The short angle list leaves room for status and Retry beside it.
            const slopeKey = node('div', 'bpb-slope-key');
            slopeKey.append(legend, feedback); detail.append(slopeKey, caption);
        }
        else detail.append(feedback, ...(key === 'cell' ? [createCellSource(doc)] : []));
        if (feature) showInfo.push(mountExperimentalLayerNote(detail, feature));
        row.details.append(detail);
        row.checkbox.addEventListener('change', () => {
            if (model.coverage?.[key] === false) { paint(); return; }
            list.say('');
            onToggle(key, row.checkbox.checked);
            paint();
        });
        const toggle = () => { if (!expanded.delete(key)) expanded.add(key); paint(); };
        row.disclosure.addEventListener('click', toggle);
        // Trouble words lead to what explains and fixes them.
        row.status.addEventListener('click', toggle);
        rows.set(key, row);
        list.add(key, { item: row.item, row: row.row, checkbox: row.checkbox, disclosure: row.disclosure, name: () => LABELS[key], offered: () => !switchedOff(key),
            words: () => overlayWords(key, { landTypes: Schema.mapLandTypes(model.landTypes), carriers: Schema.mapCarriers(model.carriers), stravaSports: readStravaSports(model.stravaSports) }), collapse() { if (expanded.delete(key)) paint(); } });
        details.set(key, { sports, fireList, carriers, analysis, detail, slider, output, capture, legend, caption, guidance, place, placeKey: '', types, allTypes, typeCount, typeRows, feedback, status, retry, captureKey: '', guidanceKey: '', legendKey: '', typesKey: '' });
    }
    element.append(trigger, panel, live);
    const position = () => {
        if (!rect) return;
        // Rects and the viewport are on-screen pixels, but styles and offsets are
        // scaled again by any CSS zoom on the page, so work in the page's pixels.
        const zoom = element.parentElement?.currentCSSZoom || 1;
        const width = (win.innerWidth || doc.documentElement.clientWidth || 320) / zoom;
        const height = (win.innerHeight || 800) / zoom;
        const scrollX = win.scrollX / zoom, scrollY = win.scrollY / zoom;
        const map = { left: rect.left / zoom, top: rect.top / zoom, bottom: rect.bottom / zoom, width: rect.width / zoom, height: rect.height / zoom };
        // Keep the whole row (Overlays plus any tool slot) inside the viewport.
        const row = Math.max(102, trigger.offsetWidth + [...slots.values()].reduce((sum, slot) => sum + (slot.offsetWidth ? slot.offsetWidth + 8 : 0), 0));
        const left = Math.max(8, Math.min(map.left - scrollX + 10, width - row - 8));
        const top = map.top + 10;
        const viewportTop = top - scrollY;
        element.hidden = map.width < 120 || map.height < 80 || map.bottom - scrollY < 42 || map.top - scrollY > height - 30;
        // Dark mode positions body, making it the containing block. Light
        // mode's static body uses the document origin instead. Neither may
        // make the button depend on a scroll callback to follow the page.
        const parent = element.offsetParent;
        const parentRect = parent && (parent !== doc.body || win.getComputedStyle(parent).position !== 'static')
            ? parent.getBoundingClientRect() : null;
        const originX = parentRect ? parentRect.left / zoom + scrollX + parent!.clientLeft - parent!.scrollLeft : 0;
        const originY = parentRect ? parentRect.top / zoom + scrollY + parent!.clientTop - parent!.scrollTop : 0;
        element.style.left = `${left + scrollX - originX}px`; element.style.top = `${top - originY}px`;
        // Fingers need larger controls, which need a wider panel.
        const panelWidth = Math.min(win.matchMedia?.('(pointer: coarse)').matches ? 300 : 232, width - 16);
        panel.style.width = `${panelWidth}px`;
        panel.style.left = `${Math.min(0, width - 8 - left - panelWidth)}px`;
        const panelTop = Number.parseFloat(win.getComputedStyle(panel).top) || 38;
        const inset = getFooterInset() / zoom;
        const bottom = Number.isFinite(inset) && inset > 0 ? Math.min(height, map.bottom - scrollY - inset) : height;
        panel.style.maxHeight = `${Math.max(40, bottom - Math.max(8, viewportTop) - panelTop - 8)}px`;
        // Tool panels in the same row share the Overlays panel's geometry.
        element.style.setProperty('--bpb-map-panel-width', panel.style.width);
        element.style.setProperty('--bpb-map-panel-left', panel.style.left);
        element.style.setProperty('--bpb-map-panel-max-height', panel.style.maxHeight);
    };
    const paint = () => {
        if (disposed) return;
        win.clearTimeout(cooldownTimer);
        const nextRetry = Math.min(...Object.values(model.statuses || {}).map(status => status.retryAt || 0).filter(value => value > Date.now()));
        if (Number.isFinite(nextRetry)) cooldownTimer = win.setTimeout(paint, Math.max(1, Math.min(86400000, nextRetry - Date.now() + 1)));
        element.dataset.theme = model.theme === 'dark' ? 'dark' : 'light';
        for (const key of model.layersOff ?? []) expanded.delete(key);
        for (const show of showInfo) show(model.development === true);
        panel.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        const state = Schema.mapOverlayState(model.state);
        const landTypes = Schema.mapLandTypes(model.landTypes);
        const chosenCarriers = Schema.mapCarriers(model.carriers);
        const landEntries = model.statuses?.land?.legendEntries;
        const hasLandTypes = landTypes.length > 0 && (!Array.isArray(landEntries) || landEntries.some(entry => landTypes.includes(entry.value || '')));
        const needsZoom = (key: string) => typeof model.zoom === 'number' && mapLayerNeedsZoom(key, model.zoom);
        slopeProvider.update(model.slopeSource ?? null, model.slopeSettingsUrl);
        const blocked = model.blocked || '';
        note.textContent = blocked; note.hidden = !blocked;
        const stravaSports = readStravaSports(model.stravaSports);
        const active = blocked ? [] : Schema.MAP_OVERLAY_IDS.filter(key => state[key].enabled && !switchedOff(key) && model.coverage?.[key] !== false);
        const failed = active.some(key => (key !== 'land' || hasLandTypes) && (key !== 'cell' || chosenCarriers.length > 0) && (key !== 'strava' || stravaSports.length > 0) && !needsZoom(key) && (key === 'snotel' || state[key].opacity > 0) && model.statuses?.[key]?.error && !model.statuses[key].permission && !model.statuses[key].stravaPage);
        builtIn = { active: active.length, failed };
        let covering = false;
        for (const key of Schema.MAP_OVERLAY_IDS) {
            const row = rows.get(key)!, detail = details.get(key)!, current = state[key], status = model.statuses?.[key] || {};
            const unavailable = model.coverage?.[key] === false;
            // Held, not cleared: the user's choice returns with a supported basemap.
            const held = !unavailable && !!blocked;
            const noTypes = key === 'land' && !hasLandTypes || key === 'cell' && !chosenCarriers.length || key === 'strava' && !stravaSports.length;
            const shown = !unavailable && !held && current.enabled && !noTypes && (key === 'snotel' || current.opacity > 0);
            const zoomedOut = shown && needsZoom(key);
            const kind = unavailable ? 'coverage' : held ? 'basemap' : !shown ? '' : zoomedOut ? 'zoom' : status.pending ? 'loading' : status.saved ? 'saved' : status.overflow ? 'zoom' : status.permission || status.stravaPage ? 'permission' : status.error ? 'error' : status.uncovered ? 'coverage' : '';
            const cooldown = (status.retryAt || 0) > Date.now();
            const summary = kind === 'loading' ? status.permission ? 'Waiting' : 'Loading'
                : kind === 'saved' ? 'Refresh failed' : kind === 'zoom' ? 'Zoom in' : kind === 'permission' ? status.partial ? 'Partly loaded' : status.stravaPage ? 'Needs Strava' : 'Needs access'
                    : kind === 'coverage' ? key === 'cell' ? 'US only' : 'No coverage' : kind === 'basemap' ? 'Not on this map' : kind === 'error' ? cooldown ? 'Service busy' : status.captureError ? 'Search failed' : status.partial ? 'Partly loaded' : 'Couldn’t load' : '';
            const heldRecovery = shown && !zoomedOut && detail.recovering && doc.activeElement === detail.retry && !status.permission && !status.stravaPage;
            const recovered = heldRecovery && !status.pending && !status.error;
            if (switchedOff(key) && row.item.contains(doc.activeElement)) trigger.focus({ preventScroll: true });
            detail.sports?.update({ selected: stravaSports, disabled: unavailable || held || !current.enabled, failed: status.failedSports });
            row.row.dataset.unavailable = String(unavailable);
            if ((unavailable || held) && ([row.checkbox, detail.slider, detail.capture].some(item => item === doc.activeElement) || detail.carriers?.element.contains(doc.activeElement))) list.focusRow(key);
            row.checkbox.checked = !unavailable && current.enabled; row.checkbox.disabled = unavailable || held || status.unavailable === true;
            if (held) row.checkbox.setAttribute('aria-describedby', note.id); else row.checkbox.removeAttribute('aria-describedby');
            row.disclosure.setAttribute('aria-expanded', String(open && expanded.has(key)));
            row.row.dataset.selected = String(open && expanded.has(key)); row.details.hidden = !open || !expanded.has(key);
            if (key === 'sentinel') covering = shown && !kind && current.opacity === 100;
            row.disclosure.setAttribute('aria-label', `Adjust ${LABELS[key]}${['snotel', 'wildfire'].includes(key) ? '' : ` opacity, ${current.opacity} percent`}${key === 'cell' && shown && !kind ? `: ${cellSummary(chosenCarriers)}` : ''}${summary ? `: ${summary}` : ''}${key === 'avalanche' && shown && status.rating && (!kind || status.rated) ? `. ${status.placeLabel}: ${status.rating}` : ''}`);
            row.disclosure.setAttribute('aria-busy', String(kind === 'loading'));
            row.amount.textContent = key === 'cell' && current.opacity ? cellSummary(chosenCarriers) : key === 'avalanche' && shown ? status.rating || 'On' : ['snotel', 'wildfire'].includes(key) ? Number.isInteger(status.count) ? `${status.count} in view` : 'On' : `${current.opacity}%`;
            if (key === 'avalanche') { row.label.hidden = !shown || !status.rating; row.label.textContent = `${status.placeLabel}:`; }
            // Trouble with one provider does not withdraw the other's rating.
            const rated = shown && status.rated === true, remark = !kind && shown && status.note || '';
            row.value.hidden = !current.enabled || Boolean(kind) && !rated; row.status.hidden = !kind && !remark;
            if (row.status.hidden && doc.activeElement === row.status) list.focusRow(key);
            if (row.status.textContent !== (summary || remark)) row.status.textContent = summary || remark;
            row.spinner.hidden = kind !== 'loading'; row.row.dataset.status = kind || (remark ? 'remark' : '');
            detail.detail.hidden = !open || !expanded.has(key);
            if (detail.slider) {
                detail.slider.value = String(current.opacity); detail.slider.disabled = unavailable || held || !current.enabled;
                detail.slider.setAttribute('aria-valuetext', `${current.opacity} percent opacity`); detail.output!.value = `${current.opacity}%`;
            }
            if (detail.analysis) {
                const time = Number.isSafeInteger(status.analysisTime) && (status.analysisTime || 0) > 0 && (status.analysisTime || 0) <= Date.now() + 300000
                    ? new Date(status.analysisTime || 0).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) + ' UTC' : '';
                detail.analysis.textContent = time ? `${status.metadataError ? 'Last known' : 'Latest NOAA'} analysis: ${time}`
                    : status.metadataPending ? 'Checking analysis time…' : 'Analysis time unavailable.';
                detail.analysis.title = time ? new Date(status.analysisTime || 0).toISOString() : '';
            }
            detail.carriers?.update(chosenCarriers, unavailable || held || !current.enabled);
            if (detail.fireList) {
                const focused = doc.activeElement, ownedFocus = detail.fireList.element.contains(focused);
                detail.fireList.update(shown ? status.fires || [] : []);
                if (ownedFocus && !focused?.isConnected) row.disclosure.focus({ preventScroll: true });
            }
            const legendKey = JSON.stringify([status.legendEntries || [], status.legend || '', key === 'snow' && status.metadataError === true]);
            if (detail.types) {
                const entries = (status.legendEntries || []).filter((entry): entry is LayerLegendEntry & {value: string} => typeof entry.value === 'string' && Schema.MAP_LAND_TYPE_IDS.includes(entry.value));
                const typesKey = JSON.stringify(entries);
                if (typesKey !== detail.typesKey) {
                    const focused = [...detail.typeRows].find(([, item]) => [item.checkbox, item.only].some(control => control === doc.activeElement));
                    detail.typesKey = typesKey; detail.typeRows.clear();
                    detail.types.replaceChildren(...entries.map(entry => {
                        const item = node('div', 'bpb-layers-land-type'); item.dataset.landType = entry.value;
                        const label = node('label'), checkbox = node('input'); checkbox.type = 'checkbox';
                        checkbox.setAttribute('aria-label', `${entry.label} land`);
                        const swatch = node('i'); swatch.style.backgroundColor = entry.color || ''; swatch.setAttribute('aria-hidden', 'true');
                        label.append(checkbox, swatch, doc.createTextNode(entry.label));
                        const only = node('button', 'bpb-layers-land-only', 'Only'); only.type = 'button'; only.setAttribute('aria-label', `Show only ${entry.label} land`);
                        checkbox.addEventListener('change', () => {
                            const selected = new Set(Schema.mapLandTypes(model.landTypes));
                            if (checkbox.checked) selected.add(entry.value); else selected.delete(entry.value);
                            onLandTypes([...selected]);
                        });
                        only.addEventListener('click', () => onLandTypes([entry.value]));
                        detail.typeRows.set(entry.value, { checkbox, only }); item.append(label, only); return item;
                    }));
                    if (focused) (unavailable || !entries.length ? row.disclosure : detail.typeRows.get(focused[0])?.checkbox || detail.allTypes!).focus({ preventScroll: true });
                }
                const count = entries.filter(entry => landTypes.includes(entry.value || '')).length;
                detail.allTypes!.checked = count > 0 && count === entries.length;
                detail.allTypes!.indeterminate = count > 0 && count < entries.length;
                detail.typeCount!.textContent = `${count} of ${entries.length}`;
                detail.allTypes!.disabled = unavailable || held || !current.enabled || !entries.length;
                for (const [value, item] of detail.typeRows) {
                    item.checkbox.checked = landTypes.includes(value);
                    item.checkbox.disabled = item.only.disabled = unavailable || held || !current.enabled;
                }
            }
            if (legendKey !== detail.legendKey) {
                detail.legendKey = legendKey;
                detail.caption.textContent = (key === 'snow' && status.metadataError ? 'Depth legend could not be refreshed. ' : '') + (status.legend || '') + (key === 'snow' ? ' This ArcGIS layer uses different color breaks from Peakbagger’s native NOAA map.' : '');
                detail.legend.replaceChildren(...(key === 'land' ? [] : status.legendEntries || []).map(entry => {
                    const item = node('span', 'bpb-layers-legend-item'), swatch = node('i');
                    swatch.style.backgroundColor = entry.color || ''; swatch.setAttribute('aria-hidden', 'true');
                    if (key === 'snow' && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(entry.image || '')) swatch.style.backgroundImage = `url("${entry.image}")`;
                    item.append(swatch, doc.createTextNode(entry.label)); return item;
                }), ...(key === 'slope' ? [] : [detail.caption]));
                if (key === 'wildfire') { const link = node('a', '', 'Official NIFC source'); link.href = WILDFIRE_SOURCE; link.target = '_blank'; link.rel = 'noopener noreferrer'; detail.legend.append(link); }
                for (const { label, href } of status.legendLinks || []) { const link = node('a', '', label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; detail.legend.append(link); }
            }
            detail.feedback.dataset.kind = recovered ? 'success' : kind;
            const busy = key === 'slope' && model.slopeSource ? `${SLOPE_PROVIDERS[model.slopeSource].name} is busy` : 'Service busy';
            detail.status.textContent = key === 'slope' && model.slopeSettingsFailed ? SLOPE_SETTINGS_FAILED : unavailable ? key === 'cell' ? CELL_OUTSIDE : 'No coverage here.' : held ? '' : !current.enabled ? status.unavailable ? status.message || '' : 'Turn on to show this overlay.'
                : noTypes ? key === 'cell' ? CELL_NO_CARRIERS : key === 'strava' ? 'Select a sport.' : 'Select a land type.' : !shown ? 'Increase opacity to show this overlay.' : zoomedOut ? `Zoom in for ${key === 'wildfire' ? 'reported fires' : key === 'sentinel' ? 'imagery' : key === 'land' ? 'public lands' : key === 'snow' ? 'snow depth' : key === 'cell' ? 'cell coverage' : key === 'strava' ? 'Strava activity' : 'slope shading'}.`
                    // Avalanche messages name each busy provider themselves.
                    : cooldown && key !== 'avalanche' ? `${status.saved ? 'Showing loaded locations. ' : ''}${busy}. Retry after ${new Date(status.retryAt || 0).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : status.message || (recovered ? 'Overlay refreshed.' : key === 'strava' ? stravaLimitNote(stravaSports) || STRAVA_SCALE : key === 'cell' ? CELL_CLEAR : '');
            if (detail.place) {
                // Clear keeps the space, so the slider stays under the pointer at 0%.
                detail.place.element.hidden = unavailable || held || !current.enabled; detail.place.element.style.visibility = shown ? '' : 'hidden';
                if (shown) detail.place.text.textContent = status.placeText || '';
                const links = shown ? status.placeLinks || [] : null, signature = JSON.stringify(links);
                if (links && signature !== detail.placeKey) {
                    detail.placeKey = signature;
                    if (detail.place.links.contains(doc.activeElement)) row.disclosure.focus({ preventScroll: true });
                    detail.place.links.replaceChildren(...links.map(({ label, href }) => {
                        const link = node('a', '', label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
                        link.title = opensIn(href); link.setAttribute('aria-label', `${label}. Opens in a new tab.`); return link;
                    }));
                }
            }
            if (detail.guidance) {
                const keys = [...new Set((Array.isArray(status.guidanceKeys) ? status.guidanceKeys : ['blm']).slice(0, 3).filter(guide => Object.hasOwn(LAND_GUIDANCE, guide)))];
                const signature = JSON.stringify(keys);
                if (signature !== detail.guidanceKey) {
                    detail.guidanceKey = signature;
                    detail.guidance.replaceChildren(...keys.map(guide => {
                        const [label, url] = LAND_GUIDANCE[guide], link = node('a', 'bpb-layers-guidance', keys.length === 1 ? 'Check camping rules' : label);
                        link.setAttribute('aria-label', label);
                        link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; return link;
                    }));
                }
            }
            if (detail.capture) {
                const captures = Array.isArray(status.captures) ? status.captures : [{ id: 'latest', label: 'Latest capture' }];
                const signature = JSON.stringify(captures);
                if (signature !== detail.captureKey) {
                    detail.captureKey = signature;
                    detail.capture.replaceChildren(...captures.map(choice => { const option = node('option', '', choice.label); option.value = choice.id; option.title = choice.title || choice.label; option.setAttribute('aria-label', option.title); return option; }));
                }
                detail.capture.value = status.capture || 'latest'; detail.capture.disabled = unavailable || held || !current.enabled || (status.capturePending ?? status.pending) === true;
                detail.capture.title = detail.capture.selectedOptions[0]?.title || '';
            }
            const showRetry = shown && !zoomedOut && (status.retry === true || heldRecovery);
            if (!showRetry && doc.activeElement === detail.retry) row.disclosure.focus({ preventScroll: true });
            detail.retry.hidden = !showRetry;
            // The avalanche rating has its own place above, so this shows only trouble.
            // It stays rendered while empty, or a screen reader could miss the first message.
            if (key === 'avalanche') detail.feedback.toggleAttribute('data-empty', !showRetry && !detail.status.textContent);
            detail.retry.textContent = ['wildfire', 'snow'].includes(key) ? status.error ? 'Retry' : 'Refresh' : status.permission ? 'Allow' : status.stravaPage ? 'Open Strava' : status.error ? 'Retry' : (heldRecovery && !status.pending || detail.reloading) ? 'Reload' : 'Retry';
            detail.retry.dataset.bpbBcPermission = String(key === 'land' && status.permission === true);
            detail.retry.dataset.bpbStravaPermission = String(key === 'strava' && status.permission === true);
            detail.retry.setAttribute('aria-label', status.permission ? key === 'strava' ? 'Allow Strava access' : 'Allow BC land maps' : status.stravaPage ? STRAVA_PAGE_ACTION : detail.retry.textContent);
            detail.retry.setAttribute('aria-disabled', String(status.pending === true || (status.retryAt || 0) > Date.now()));
            detail.retry.title = (status.retryAt || 0) > Date.now() ? `Try again after ${new Date(status.retryAt || 0).toLocaleTimeString()}` : '';
        }
        list.setCover(covering); position();
    };
    const setOpen = (value: boolean) => {
        if (open === value) return;
        open = value;
        if (!open) {
            element.querySelector<HTMLDialogElement>('dialog.bpb-slope-info[open]')?.close();
            expanded.clear(); list.close();
        }
        paint(); if (open) list.rewind(); onOpen(open);
        // Map tool panels in this row close each other. The detail is a plain
        // string so isolated-world tools can hear it.
        if (open) doc.dispatchEvent(new win.CustomEvent('bpb-map-panel-open', { detail: 'overlays' }));
    };
    trigger.addEventListener('click', () => setOpen(!open));
    element.addEventListener('keydown', event => {
        // Coordinate search shares this element and closes itself.
        const target = event.target as Element;
        if (event.key !== 'Escape' || !open || event.defaultPrevented || event.isComposing || target !== trigger && !panel.contains(target) || target.closest('select, dialog')) return;
        // The press ends here: in 3D the page would also leave the 3D map.
        event.preventDefault(); event.stopPropagation();
        if (list.escape()) return;
        setOpen(false); trigger.focus({ preventScroll: true });
    });
    const panelOpened = (event: Event) => { if ((event as CustomEvent).detail === 'search') setOpen(false); };
    doc.addEventListener('bpb-map-panel-open', panelOpened);
    paint();
    return {
        element, trigger, list,
        render(next: LayerControlModel) {
            model = next;
            const key = JSON.stringify([Schema.mapOverlayState(model.state), Schema.mapLandTypes(model.landTypes), Schema.mapCarriers(model.carriers), model.coverage, model.zoom, model.blocked, model.layersHeld]);
            if (key !== inspectionKey) { inspectionKey = key; notifyLayerInspection(doc); }
            paint();
        },
        position(next: Pick<DOMRect, 'left' | 'top' | 'bottom' | 'width' | 'height'>) {
            // Store document coordinates when the owner measures the map.
            // Async status paints can run before its next scroll callback.
            rect = { left: next.left + win.scrollX, top: next.top + win.scrollY,
                bottom: next.bottom + win.scrollY, width: next.width, height: next.height };
            position();
        },
        isOpen: () => open,
        close: () => setOpen(false),
        // An empty, extension-owned child in the trigger row for another map
        // tool to mount into. This control positions it and never reads it.
        slot(name: string) {
            let slot = slots.get(name);
            if (!slot) {
                slot = node('div', 'bpb-map-tools'); slot.dataset.bpbSlot = name;
                ([...slots.values()].at(-1) || trigger).after(slot);
                slots.set(name, slot);
                // The tool renders into the slot later; keep the row's
                // right-edge clamp current as its width changes.
                if (win.ResizeObserver) { slotObserver ??= new win.ResizeObserver(() => position()); slotObserver.observe(slot); }
                position();
            }
            return slot;
        },
        slots: () => [...slots.values()],
        announce(message: string) { live.textContent = message; },
        dispose() { disposed = true; removeAccuracy?.(); list.dispose(); unregister(); notifyLayerInspection(doc); win.clearTimeout(cooldownTimer); doc.removeEventListener('bpb-map-panel-open', panelOpened); slotObserver?.disconnect(); element.remove(); },
    };
}
