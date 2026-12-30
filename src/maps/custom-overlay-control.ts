// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import {
    readCustomRegistry,
    readCustomSource,
    readCustomSelection,
    CUSTOM_LIMITS,
} from './custom-overlay-schema.ts';
import { createCustomClient, customPoolForWindow, customFailure } from './custom-overlay-client.ts';
import { probeCustomSource } from './custom-overlay-probe.ts';
import {
    createCustomRenderer,
    type CustomOverlayStatus,
    type CustomRendererMap,
    type CustomRendererOptions,
    type CustomRendererWindow,
    type CustomRenderSource,
} from './custom-overlay-render.ts';
import { resolveOverlayOrder } from './map-overlay-order.ts';
import { createOverlayRow, type OverlayList, type OverlayRowElements } from './overlay-list.ts';
import { PRIVATE_LIMITS } from './custom-overlay-private.ts';
import type { CustomGeoJsonCollection, CustomMvtResult, CustomParseRequest } from './custom-overlay-data.ts';

export interface CustomControlView {
    center?: { lat: number; lng: number } | null;
    zoom?: number;
    bounds?: number[];
    footer?: number;
}

export interface CustomControlStatus {
    pending?: boolean;
    error?: boolean;
    partial?: boolean;
    lower?: boolean;
    message?: string;
    code?: string;
    status?: number;
    retryAt?: number;
}

export interface CustomOverlayControlOptions {
    win: CustomRendererWindow;
    /** The Overlays menu's list, which this owner adds its rows to. */
    list: OverlayList;
    onChange?: () => void;
    readView: () => CustomControlView | null | undefined;
}

interface CustomControlSource extends CustomRenderSource {
    name: string;
}

interface CustomControlRegistry {
    schemaVersion: number;
    revision: number;
    generation?: number;
    order?: string[];
    sources: CustomControlSource[];
}

interface ParseJobEntry {
    resolve(value: CustomGeoJsonCollection | CustomMvtResult): void;
    reject(reason?: unknown): void;
    done(): void;
}

interface ControlRow extends OverlayRowElements {
    slider: HTMLInputElement;
    output: HTMLOutputElement;
    attribution: HTMLParagraphElement;
    message: HTMLParagraphElement;
    retry: HTMLButtonElement;
    approve: HTMLButtonElement;
    settings: HTMLAnchorElement;
    open: boolean;
    intent: string;
}

export function createCustomOverlayControl({
    win,
    list,
    onChange = () => {},
    readView,
}: CustomOverlayControlOptions) {
    const tag = '__bpbCustomOverlays';
    const mapId = crypto.randomUUID();
    const selected = new Map<string, number>();
    const reloads: Record<string, number> = {};
    const rows = new Map<string, ControlRow>();
    const parseJobs = new Map<string, ParseJobEntry>();
    let sources: CustomControlSource[] = [];
    let preferences: Record<string, number> = {};
    let engine: ReturnType<typeof createCustomRenderer> | null = null;
    let native: { win: CustomRendererWindow; map: CustomRendererMap } | null = null;
    let terrain = false;
    let active = true;
    // The native basemap cannot show overlays: keep selections, draw nothing.
    let held = false;
    let registryVersion = 0;
    let libraryGeneration: number | null = null;
    let previewId: string | null = null;
    let previewBaseline: { revision: number | undefined } | null = null;
    let pendingAdoption: { id: string; sourceRevision: number; enabled: boolean }[] | null = null;
    const statuses: Record<string, CustomControlStatus> = {};
    const pool = customPoolForWindow(win);
    const taskJobs = new Map<string, AbortController>();
    const terrainTasks = new Set<string>();
    const refreshes = new Map<string, string>();

    const send = (detail: Record<string, unknown>): void =>
        win.postMessage({ [tag]: true, dir: 'toCS', ...detail }, win.location.origin);

    const parse = (job: CustomParseRequest, signal?: AbortSignal | null): Promise<CustomGeoJsonCollection | CustomMvtResult> =>
        new Promise((resolve, reject) => {
            const requestId = crypto.randomUUID();
            let timer: ReturnType<typeof setTimeout> | undefined;
            const abort = (): void => {
                clearTimeout(timer);
                parseJobs.get(requestId)?.done();
                parseJobs.delete(requestId);
                send({ type: 'cancelParse', requestId });
                reject(new DOMException('Cancelled.', 'AbortError'));
            };
            timer = setTimeout(() => { abort(); }, 10000);
            if (signal?.aborted) { abort(); return; }
            signal?.addEventListener('abort', abort, { once: true });
            parseJobs.set(requestId, {
                resolve,
                reject,
                done() {
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', abort);
                },
            });
            send({ type: 'parse', requestId, job });
        });

    const node = <K extends keyof HTMLElementTagNameMap>(tagName: K, text?: string): HTMLElementTagNameMap[K] => {
        const element = win.document.createElement(tagName);
        if (text != null) element.textContent = text;
        return element;
    };

    let settingsUrl = '#custom-map-layers';
    const settingsLink = (link: HTMLAnchorElement): void => {
        link.href = settingsUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.dataset.bpbCustomSettings = '';
    };
    settingsLink(list.addLink);

    // The worker owns the saved order. What the user just arranged stands until
    // it answers, and stays, unsaved, when it refuses. One request at a time
    // carries the latest arrangement, so holding an arrow key cannot race.
    let savedOrder: string[] | undefined;
    let arranged: string[] | null = null;
    let arranging: { requestId: string; order: string[]; timer: ReturnType<typeof setTimeout> } | null = null;
    const customIds = (): string[] => sources.map(source => source.id);
    const saveOrder = (): void => {
        if (!arranged || arranging) return;
        const requestId = crypto.randomUUID();
        arranging = { requestId, order: arranged, timer: setTimeout(() => orderSaved(requestId, false), 10000) };
        send({ type: 'arrange', mapId, requestId, order: arranged });
    };
    const orderSaved = (requestId: unknown, ok: boolean): void => {
        if (arranging?.requestId !== requestId) return;
        const { order, timer } = arranging!;
        clearTimeout(timer);
        arranging = null;
        if (order !== arranged) { saveOrder(); return; }
        if (ok) { savedOrder = order; arranged = null; }
        list.setSaved(ok);
    };
    const disconnect = list.connect({
        arrange(order) {
            arranged = order;
            sources = [...sources].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
            publish();
            saveOrder();
        },
        retry: saveOrder,
    });

    const currentSources = (): CustomControlSource[] =>
        sources.filter(source => selected.get(source.id) === source.revision).slice(0, CUSTOM_LIMITS.active);

    const publish = (): void => {
        if (active && !terrain) engine?.update(currentSources(), preferences, reloads);
        onChange();
    };

    const paint = (): void => {
        for (const id of rows.keys()) {
            if (!sources.some(source => source.id === id)) {
                list.remove(id);
                rows.delete(id);
            }
        }
        for (const source of sources) {
            let row = rows.get(source.id);
            if (!row) {
                const parts = createOverlayRow(win.document);
                const { checkbox } = parts;
                parts.item.classList.add('bpb-custom-source');
                parts.row.dataset.customLayer = source.id;
                const slider = node('input');
                slider.type = 'range';
                slider.min = '0';
                slider.max = '100';
                slider.dataset.bpbCustomOpacity = source.id;
                slider.setAttribute('form', '');
                slider.id = `${mapId}-${source.id}-opacity`;
                const opacity = node('label');
                const output = node('output');
                opacity.className = 'bpb-layers-opacity';
                opacity.htmlFor = slider.id;
                opacity.append(node('span', 'Opacity'), output);
                const ends = node('div');
                ends.className = 'bpb-layers-opacity-ends';
                ends.setAttribute('aria-hidden', 'true');
                ends.append(node('span', 'Clear'), node('span', 'Solid'));
                const attribution = node('p');
                const message = node('p');
                const retry = node('button', 'Retry');
                const edit = node('a', 'Edit in Settings');
                const approve = node('button', 'Approve private access…');
                approve.type = 'button';
                approve.dataset.bpbPrivateLayer = source.id;
                retry.type = 'button';
                settingsLink(edit);
                message.className = 'bpb-custom-feedback';
                const help = node('details');
                const helpTitle = node('summary', 'Troubleshooting');
                help.append(
                    helpTitle,
                    node('p', 'Public sources need browser access (CORS). Private request parameters use BPB’s limited background relay and require approval in BPB. Check the provider URL, source format and access settings.'),
                );
                const actions = node('div');
                actions.className = 'bpb-custom-actions';
                actions.append(approve, retry, edit);
                const detail = node('section');
                detail.className = 'bpb-layers-detail';
                detail.append(opacity, slider, ends, attribution, actions, message, help);
                parts.details.append(detail);
                row = {
                    ...parts,
                    slider,
                    output,
                    attribution,
                    message,
                    retry,
                    approve,
                    settings: edit,
                    open: false,
                    intent: crypto.randomUUID(),
                };
                rows.set(source.id, row);
                const added = row;
                const setOpen = (open: boolean): void => {
                    if (added.open === open) return;
                    added.open = open;
                    paint();
                };
                parts.disclosure.addEventListener('click', () => setOpen(!added.open));
                parts.status.addEventListener('click', () => setOpen(!added.open));
                list.add(source.id, {
                    item: parts.item,
                    row: parts.row,
                    checkbox,
                    disclosure: parts.disclosure,
                    name: () => sources.find(item => item.id === source.id)?.name ?? source.name,
                    collapse: () => setOpen(false),
                });
                checkbox.addEventListener('change', () => {
                    const latest = sources.find(item => item.id === source.id);
                    if (!latest) return;
                    if (checkbox.checked && selected.size >= CUSTOM_LIMITS.active) {
                        checkbox.checked = false;
                        list.say(`Up to ${CUSTOM_LIMITS.active} custom layers at once`);
                        return;
                    }
                    list.say('');
                    refreshes.delete(source.id);
                    added.intent = crypto.randomUUID();
                    if (checkbox.checked) selected.set(source.id, latest.revision);
                    else selected.delete(source.id);
                    statuses[source.id] = {};
                    publish();
                    paint();
                });
                slider.oninput = () => {
                    preferences[source.id] = +slider.value;
                    publish();
                    paint();
                };
                retry.onclick = () => {
                    if (!selected.has(source.id)
                        || sources.find(item => item.id === source.id)?.privateRequests
                        || statuses[source.id]?.pending
                        || (statuses[source.id]?.retryAt ?? 0) > Date.now()) return;
                    reloads[source.id] = (reloads[source.id] || 0) + 1;
                    publish();
                };
            }
            const status: CustomControlStatus = refreshes.has(source.id)
                ? { ...statuses[source.id], pending: true }
                : statuses[source.id] || {};
            const enabled = selected.has(source.id);
            row.name.textContent = source.name;
            row.checkbox.setAttribute('aria-label', source.name);
            row.details.hidden = !row.open;
            row.row.dataset.selected = String(row.open);
            row.disclosure.setAttribute('aria-expanded', String(row.open));
            row.settings.href = settingsUrl;
            row.checkbox.checked = enabled;
            row.checkbox.disabled = row.slider.disabled = held;
            row.slider.value = String(preferences[source.id] ?? source.appearance.opacity);
            row.slider.setAttribute('aria-label', `${source.name} opacity`);
            row.output.value = row.amount.textContent = `${row.slider.value}%`;
            row.spinner.hidden = !enabled || !status.pending;
            row.value.hidden = !enabled || Boolean(status.pending) || Boolean(status.error);
            row.status.textContent = enabled
                ? status.pending
                    ? 'Loading'
                    : status.error
                        ? status.partial
                            ? 'Partly loaded'
                            : status.code === 'approval' || status.code === 'permission' ? 'Needs access' : 'Couldn’t load'
                        : ''
                : '';
            row.row.dataset.status = !enabled ? '' : status.pending ? 'loading' : status.error ? 'error' : '';
            const view = readView();
            const zoom = view?.zoom;
            const zoomedOut = source.kind !== 'geojson'
                && typeof zoom === 'number'
                && Number.isFinite(zoom)
                && zoom < (source.source.minNativeZoom ?? 0) + (source.kind === 'mvt' || (source.kind === 'raster' && source.source.tileSize === 512) ? 1 : 0);
            if (enabled && zoomedOut) {
                row.value.hidden = true;
                row.spinner.hidden = true;
                row.status.textContent = 'Zoom in';
                row.row.dataset.status = 'zoom';
            }
            if (held) {
                row.value.hidden = true;
                row.spinner.hidden = true;
                row.status.textContent = 'Not on this map';
                row.row.dataset.status = 'basemap';
            }
            row.disclosure.setAttribute('aria-label', `Adjust ${source.name} opacity, ${row.slider.value} percent${row.status.textContent ? `: ${row.status.textContent}` : ''}`);
            row.status.hidden = !row.status.textContent;
            if (row.status.hidden && win.document.activeElement === row.status) list.focusRow(source.id);
            row.attribution.textContent = [{ raster: 'Raster tiles', mvt: 'Vector tiles', geojson: 'GeoJSON' }[source.kind], source.attribution.text]
                .filter(Boolean).join(' · ');
            row.message.textContent = enabled
                ? zoomedOut
                    ? 'Zoom in to this source’s available range.'
                    : status.error && status.code === 'access'
                        ? 'Source unavailable. Check the URL or provider CORS settings.'
                        : status.error
                            ? customFailure(status)
                            : status.lower
                                ? 'Showing enlarged tiles from a lower zoom level. Zoom out for the source’s original detail.'
                                : status.pending ? 'Loading map tiles…' : status.message || 'Loading status appears here.'
                : 'Enable to load this source.';
            if (held) row.message.textContent = 'Choose another basemap to show this overlay.';
            row.retry.hidden = held;
            row.retry.setAttribute('aria-disabled', String(held || !enabled || Boolean(status.pending) || (status.retryAt ?? 0) > Date.now()));
            row.retry.dataset.bpbCustomRefresh = source.privateRequests ? source.id : '';
            row.retry.dataset.revision = String(source.revision);
            row.retry.dataset.mapId = mapId;
            row.retry.dataset.intent = row.intent;
            row.retry.textContent = status.error ? 'Retry' : 'Reload';
            row.approve.hidden = !source.privateRequests;
            row.approve.dataset.revision = String(source.revision);
            if (source.privateRequests && enabled && status.code === 'approval') {
                row.message.textContent = `Approve access in BPB, then Retry. Each approval allows up to ${PRIVATE_LIMITS.grantRequests.toLocaleString('en-US')} requests for ${PRIVATE_LIMITS.grantMs / 3600000} hours.`;
            }
        }
        list.setOrder(resolveOverlayOrder(arranged ?? savedOrder, customIds()));
    };

    const onStatus = (id: string, nextStatus: CustomControlStatus | CustomOverlayStatus): void => {
        const before = statuses[id]?.message;
        statuses[id] = nextStatus;
        paint();
        if (!nextStatus.pending && nextStatus.message && nextStatus.message !== before) {
            list.announce(`${sources.find(source => source.id === id)?.name || 'Overlay'}: ${nextStatus.error ? customFailure(nextStatus) : nextStatus.message}`);
        }
    };

    const getRegistry = async (): Promise<void> => {
        send({ type: 'get', mapId });
    };

    const cancelTasks = (): void => {
        for (const owner of taskJobs.values()) owner.abort();
        taskJobs.clear();
        for (const requestId of terrainTasks) {
            win.postMessage({ __bpbTerrain: true, dir: 'toCS', type: 'customTask', action: 'cancel', requestId, mapId }, win.location.origin);
            send({ type: 'taskReply', requestId, reply: { ok: false, error: 'Test cancelled. The map or source changed.' } });
        }
        terrainTasks.clear();
    };

    const handle = async (event: MessageEvent): Promise<void> => {
        const data = event.data as Record<string, unknown> | null | undefined;
        if (event.source !== win || event.origin !== win.location.origin || !data?.[tag] || data.dir !== 'toPage' || !active) return;
        if (data.type === 'registry') {
            if (data.mapId && data.mapId !== mapId) return;
            const registry = readCustomRegistry(data.registry) as CustomControlRegistry | null;
            if (!registry) {
                list.say('Saved custom layers are unavailable. Reload the page to try again.', { error: true, beside: true });
                return;
            }
            if (libraryGeneration !== null && libraryGeneration !== (registry.generation || 0)) {
                selected.clear();
                previewId = previewBaseline = pendingAdoption = null;
                cancelTasks();
            }
            libraryGeneration = registry.generation || 0;
            try {
                const url = new URL(String(data.settingsUrl ?? ''));
                if (['chrome-extension:', 'moz-extension:'].includes(url.protocol) && url.pathname === '/options/options.html') {
                    settingsUrl = url.href;
                    list.addLink.href = settingsUrl;
                }
            } catch { /* Wait for the isolated bridge's packaged destination. */ }
            sources = registry.sources;
            savedOrder = registry.order;
            if (arranged) {
                const order = arranged, stored = resolveOverlayOrder(savedOrder, customIds());
                sources = [...sources].sort((a, b) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99));
                // The answer can be late or lost, but the library itself shows
                // that this arrangement was saved.
                if ((!arranging || arranging.order === order) && resolveOverlayOrder(order, customIds()).join() === stored.join()) {
                    clearTimeout(arranging?.timer);
                    arranging = arranged = null;
                    list.setSaved(true);
                }
            }
            preferences = (data.preferences as Record<string, number>) || {};
            registryVersion++;
            refreshes.clear();
            for (const id of selected.keys()) {
                const source = sources.find(item => item.id === id);
                if (source) selected.set(id, source.revision);
                else if (id !== previewId) selected.delete(id);
            }
            if (pendingAdoption) {
                for (const item of pendingAdoption) {
                    if (sources.some(source => source.id === item.id && source.revision === item.sourceRevision)) {
                        selected.set(item.id, item.sourceRevision);
                    }
                }
                pendingAdoption = null;
            }
            publish();
            paint();
        }
        if (data.type === 'settingsError') {
            list.say(String(data.message ?? ''), { error: true, beside: true });
        }
        if (data.type === 'parsed') {
            const requestId = data.requestId as string;
            const entry = parseJobs.get(requestId);
            if (!entry) return;
            parseJobs.delete(requestId);
            entry.done();
            const reply = data.reply as { ok?: boolean; value?: CustomGeoJsonCollection | CustomMvtResult } | undefined;
            if (reply?.ok && reply.value !== undefined) entry.resolve(reply.value);
            else entry.reject(new Error('Invalid or oversized vector data.'));
        }
        if (data.mapId !== mapId) return;
        if (data.type === 'arranged') { orderSaved(data.requestId, data.ok === true); return; }
        const messageId = data.id as string;
        if (data.type === 'refreshPending' && selected.get(messageId) === data.revision && rows.get(messageId)?.intent === data.intent) {
            refreshes.set(messageId, data.requestId as string);
            paint();
        }
        if (data.type === 'refreshReply' && refreshes.get(messageId) === data.requestId) {
            refreshes.delete(messageId);
            if (selected.get(messageId) !== data.revision || rows.get(messageId)?.intent !== data.intent) return;
            const reply = data.reply as { ok?: boolean; code?: string; error?: string } | undefined;
            if (reply?.ok) {
                reloads[messageId] = (reloads[messageId] || 0) + 1;
                publish();
                paint();
            } else {
                onStatus(messageId, {
                    ...statuses[messageId],
                    pending: false,
                    error: true,
                    code: reply?.code || 'private-source',
                    message: reply?.error || 'Couldn’t refresh this source. Try again.',
                });
            }
        }
        if (data.type === 'preview') {
            const sourceId = data.sourceId as string;
            if (!previewId) previewBaseline = { revision: selected.get(sourceId) };
            previewId = sourceId;
            selected.set(previewId, data.sourceRevision as number);
            send({ type: 'get', mapId });
        }
        if (data.type === 'previewEnd') {
            if (previewId && data.savedRevision !== selected.get(previewId)) {
                if (previewBaseline?.revision) selected.set(previewId, previewBaseline.revision);
                else selected.delete(previewId);
            }
            previewId = previewBaseline = null;
            void getRegistry();
        }
        if (data.type === 'taskCancel') {
            const requestId = data.requestId as string;
            taskJobs.get(requestId)?.abort();
            if (terrain) {
                win.postMessage({ __bpbTerrain: true, dir: 'toCS', type: 'customTask', requestId, action: 'cancel', mapId }, win.location.origin);
            }
            return;
        }
        if (data.type === 'task') {
            const source = readCustomSource(data.source) as CustomControlSource | null;
            const view = readView();
            if (!source) return;
            const requestId = data.requestId as string;
            if (terrain) {
                terrainTasks.add(requestId);
                win.postMessage({
                    __bpbTerrain: true,
                    dir: 'toCS',
                    type: 'customTask',
                    requestId,
                    mapId,
                    action: data.action,
                    id: source.id,
                    sourceRevision: source.revision,
                }, win.location.origin);
                return;
            }
            const owner = new AbortController();
            taskJobs.set(requestId, owner);
            const activeWin = native?.win || win;
            const client = createCustomClient({ fetchImpl: activeWin.fetch.bind(activeWin), parse, pool });
            try {
                let value: unknown;
                if (data.action === 'resolve') {
                    value = await client.resolve(
                        source as Parameters<typeof client.resolve>[0],
                        owner.signal,
                        false,
                        (data.detection as Parameters<typeof client.resolve>[3]) || {},
                    );
                } else if (data.action === 'test') {
                    value = await probeCustomSource(
                        client as Parameters<typeof probeCustomSource>[0],
                        source as Parameters<typeof probeCustomSource>[1],
                        view as Parameters<typeof probeCustomSource>[2],
                        owner.signal,
                        '2D',
                    );
                } else {
                    throw new Error('Choose a visible map to test this source.');
                }
                send({ type: 'taskReply', requestId, reply: { ok: true, value } });
            } catch (error) {
                send({ type: 'taskReply', requestId, reply: { ok: false, error: customFailure(error) } });
            } finally {
                taskJobs.delete(requestId);
            }
        }
    };

    const cancelParsers = (): void => {
        for (const [requestId, entry] of parseJobs) {
            entry.done();
            send({ type: 'cancelParse', requestId });
            entry.reject(new DOMException('Cancelled.', 'AbortError'));
        }
        parseJobs.clear();
    };

    const visibility = (): void => { if (win.document.hidden) cancelTasks(); };
    win.document.addEventListener('visibilitychange', visibility);
    win.addEventListener('message', handle);
    void getRegistry();

    return {
        mapId,
        /** Every area overlay, top first, as the map should draw it now. */
        order: (): readonly string[] => resolveOverlayOrder(arranged ?? savedOrder, customIds()),
        credits: () => currentSources().filter(source => preferences[source.id] !== 0)
            .map(source => ({ id: source.id, ...source.attribution })),
        snapshot: () => ({
            custom: [...selected].slice(0, 3).map(([id, sourceRevision]) => ({ id, sourceRevision, enabled: true })),
            customSession: mapId,
            customRevision: registryVersion,
            customOpacity: { ...preferences },
            customReloads: { ...reloads },
            order: resolveOverlayOrder(arranged ?? savedOrder, customIds()),
        }),
        adopt(value: unknown): void {
            pendingAdoption = readCustomSelection(value);
            for (const item of pendingAdoption) {
                if (sources.some(source => source.id === item.id && source.revision === item.sourceRevision)) {
                    selected.set(item.id, item.sourceRevision);
                }
            }
            publish();
            paint();
        },
        bind(owner: CustomRendererWindow, map: CustomRendererMap): void {
            engine?.dispose();
            engine = null;
            native = { win: owner, map };
            if (held) { paint(); return; }
            engine = createCustomRenderer({
                win: owner,
                map,
                parse,
                pool,
                onStatus,
                requestWindow: win,
                overlayOrder: () => resolveOverlayOrder(arranged ?? savedOrder, customIds()),
            } as CustomRendererOptions);
            publish();
            paint();
        },
        // While the native basemap cannot show overlays, keep selections but
        // render nothing. The owner binds the map again when it is released.
        hold(value: boolean): void {
            if (held === value) return;
            held = value;
            if (value) {
                refreshes.clear();
                for (const row of rows.values()) row.intent = crypto.randomUUID();
                engine?.dispose();
                engine = null;
                cancelParsers();
                cancelTasks();
            }
            paint();
        },
        suspend(): void {
            refreshes.clear();
            for (const row of rows.values()) row.intent = crypto.randomUUID();
            engine?.dispose();
            engine = null;
            cancelParsers();
            cancelTasks();
        },
        mode(value: boolean): void {
            if (terrain !== value) {
                refreshes.clear();
                for (const row of rows.values()) row.intent = crypto.randomUUID();
                cancelTasks();
                for (const id of selected.keys()) statuses[id] = { pending: true };
            }
            terrain = value;
            if (value) {
                engine?.dispose();
                engine = null;
            }
            paint();
        },
        cancelTasks,
        taskReply(data: { mapId?: unknown; requestId?: unknown; reply?: unknown }): void {
            if (data.mapId === mapId && typeof data.requestId === 'string' && terrainTasks.delete(data.requestId)) {
                send({ type: 'taskReply', requestId: data.requestId, reply: data.reply });
            }
        },
        status: onStatus,
        refresh: paint,
        dispose(): void {
            active = false;
            engine?.dispose();
            cancelParsers();
            cancelTasks();
            win.removeEventListener('message', handle);
            win.document.removeEventListener('visibilitychange', visibility);
            if (arranging) clearTimeout(arranging.timer);
            disconnect();
            for (const id of rows.keys()) list.remove(id);
        },
    };
}
