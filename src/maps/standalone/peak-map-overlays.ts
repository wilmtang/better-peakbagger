// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { settings, type SettingsData } from '../../settings/settings.ts';
import type { ErrorEvent as MapErrorEvent } from 'maplibre-gl';
import { settingsSchema as Schema, type SlopeProvider } from '../../settings/settings-schema.ts';
import { createTerrainOverlays } from '../../terrain/terrain-overlays.ts';
import { createTerrainSnotelMarkers } from '../../snow/snotel-map-marker.ts';
import { createSnotelMapReveal } from '../../snow/snotel-map-view.ts';
import { readSnotelMapStations, type SnotelMapStation } from '../../snow/snotel-map-data.ts';
import { nearbySnotelStations } from '../../snow/snotel-data.ts';
import type { SnotelClient } from '../../snow/snotel-client.ts';
import { BC_LAND_PERMISSION } from '../canadian-land.ts';
import type { OverlayList } from '../overlay-list.ts';
import { createCustomOverlayControl } from '../custom-overlay-control.ts';
import { acceptSlopeStatus, mergeLandCooldowns, readForecastCooldowns, readLandCooldowns, readLayerStatus, readSlopeCooldowns } from '../map-layer-protocol.ts';
import { watchSlopeSource } from '../slope-source.ts';
import { watchPageReturn } from '../../ui/page-return.ts';
import { installSettingsLink } from '../../ui/settings-link.ts';
import { trustedActions } from '../../background/trusted-actions.ts';
import { mapLayerNeedsZoom } from '../map-layer-control.ts';
import { registerLayerInspection, notifyLayerInspection, type LayerStatus } from '../map-layer-inspection.ts';
import { overlayBounds, mapOverlayCoverage, OVERLAY_MIN_ZOOM, publicLandInfo, rasterLoadingText, SLOPE_BANDS, SLOPE_LEGEND, viewportStations } from '../map-overlay-providers.ts';
import { sentinelTarget } from '../sentinel-core.ts';
import { createSnowDepthMetadata, SNOW_DEPTH_LEGEND } from '../snow-depth.ts';
import { WILDFIRE_LEGEND } from '../wildfire-core.ts';
import { STRAVA_LEGEND, STRAVA_LINKS, STRAVA_PERMISSION, STRAVA_RETURN_GAP_MS, openStravaHeatmap } from '../strava-heatmap.ts';
import { readStravaSports } from '../strava-sports.ts';
import { EXPERIMENTAL_LAYER_IDS, experimentalLayersOff } from '../../settings/experimental-features.ts';
import { slopeOwnsFill } from '../avalanche-style.ts';
import type { SummitPoint } from '../map-summit.ts';
import { createForecastLayer } from '../../avalanche/forecast-layer.ts';
import type { createPeakMapRenderer } from './peak-map-renderer.ts';

type LayerState = ReturnType<typeof Schema.mapOverlayState>;
type OverlayStatus = LayerStatus & { metadataRetryAt?: number; loadedAt?: number };

export interface PeakOverlayView {
    state: LayerState;
    landTypes: string[];
    carriers: string[];
    stravaSports: string[];
    /** Overlays whose experimental switch is off. */
    layersOff: readonly string[];
    development: boolean;
    statuses: Record<string, OverlayStatus>;
    coverage: Record<string, boolean>;
    zoom: number;
    snotelAllowed: boolean;
    customCount: number;
    slopeSource: SlopeProvider | null;
    slopeSettingsFailed: boolean;
    customCredits: readonly { id: string; text: string; url?: string | null }[];
}

// The layers whose tiles need the user's permission, and what each prompt is for.
const ACCESS: Record<string, { permission: { origins: string[] }; name: string }> = {
    land: { permission: BC_LAND_PERMISSION, name: 'BC' },
    strava: { permission: STRAVA_PERMISSION, name: 'Strava' },
};

type Renderer = ReturnType<typeof createPeakMapRenderer>;
interface Options {
    renderer: Renderer;
    list: OverlayList;
    client: SnotelClient;
    /** The open peak, if any. */
    subject: () => SummitPoint | null;
    onView: (view: PeakOverlayView) => void;
    previous?: PeakOverlayView | null;
    previousCustom?: unknown;
}

export const layerZoom = (zoom: number) => zoom + 1; // Provider zoom is the native 256 px convention.

export function createPeakMapOverlays({ renderer, list, client, subject, onView, previous, previousCustom }: Options) {
    const { map, maplibre } = renderer;
    let state = Schema.mapOverlayState(previous?.state);
    let landTypes = Schema.mapLandTypes(previous?.landTypes), carriers = Schema.mapCarriers(previous?.carriers), stravaSports = readStravaSports(previous?.stravaSports);
    let statuses: Record<string, OverlayStatus> = {
        sentinel: { legend: 'Copernicus Sentinel-2 · Microsoft Planetary Computer. Scene clouds can obscure coverage.' },
        snow: { legend: SNOW_DEPTH_LEGEND },
        slope: { legend: SLOPE_LEGEND, providerCooldowns: readSlopeCooldowns(previous?.statuses.slope?.providerCooldowns),
            legendEntries: SLOPE_BANDS.map(band => ({ label: band.to === 91 ? '≥45°' : band.from + '–' + band.to + '°', color: 'rgb(' + band.color.join(',') + ')' })) },
        // Partial coverage can have a provider deadline without an aggregate one.
        land: { providerCooldowns: readLandCooldowns(previous?.statuses.land?.providerCooldowns) },
        snotel: { legend: 'NRCS active stations in the visible map. Station observations may differ from route conditions.' },
        wildfire: { legend: WILDFIRE_LEGEND },
        avalanche: {}, // The forecast layer owns its own row.
        cell: {}, // The menu states its source, date and caveat.
        strava: { legend: STRAVA_LEGEND, legendLinks: STRAVA_LINKS },
    };
    for (const id of Schema.MAP_OVERLAY_IDS) {
        if (id === 'slope' || id === 'avalanche') continue; // Their deadlines follow their providers.
        const retryAt = previous?.statuses[id]?.retryAt;
        if (retryAt && retryAt > Date.now()) statuses[id] = { ...statuses[id], retryAt, retry: true, error: true, message: 'Map service is busy. Try again later.' };
    }
    const access: Record<string, 'pending' | 'denied' | undefined> = {};
    let active = true, snotelAllowed = false, layersOff: readonly string[] = experimentalLayersOff(null), switchesRead = false, development = false, menuOpen = false, touched = !!previous;
    let revision = 0, capture: ReturnType<typeof sentinelTarget> = null, inspectionKey = '';
    let stationTimer: ReturnType<typeof setTimeout> | undefined, stationOwner: AbortController | null = null;
    let stations: SnotelMapStation[] = [], stationViewKey = '', nearbyId: number | null = null, nearbyReady = false, cardAvailable = false;
    let coverage: Record<string, boolean> = {};
    let slopeSource: SlopeProvider | null = null, slopeSettingsFailed = false;
    let zoom = layerZoom(map.getZoom());
    let selectable = new Set<string>();
    const postSnow = (detail: Record<string, unknown>) => window.postMessage({ __bpbPeakSnow: true, dir: 'toCS', ...detail }, location.origin);
    const markers = createTerrainSnotelMarkers({
        maplibre, document, canSelect: id => selectable.has(id),
        onSelect: stationId => postSnow({ type: 'select', stationId }),
    });
    const reveal = createSnotelMapReveal({ window, terrain: true, getMap: () => map, getOcclusions: () => {
        const bounds = renderer.canvas.getBoundingClientRect();
        return [...document.querySelectorAll('.map-top-controls, .map-navigation, .bpb-layers-panel:not([hidden]), .bpb-map-stats')]
            .map(node => node.getBoundingClientRect())
            .filter(rect => rect.width && rect.height && bounds.width && bounds.height)
            .map(rect => [(rect.left - bounds.left) / bounds.width, (rect.top - bounds.top) / bounds.height,
                (rect.right - bounds.left) / bounds.width, (rect.bottom - bounds.top) / bounds.height]
                .map(value => Math.max(0, Math.min(1, value))));
    } });
    const bounds = () => {
        const area = map.getBounds();
        return overlayBounds([area.getWest(), area.getSouth(), area.getEast(), area.getNorth()]);
    };
    // Until the experimental switches are read, and again after this page was
    // cached, every layer that has one waits. The user's choice is kept.
    const heldLayers = () => switchesRead ? layersOff : EXPERIMENTAL_LAYER_IDS;
    const isOn = (id: string) => state[id].enabled && !heldLayers().includes(id);
    const drawnState = () => ({ ...state, ...Object.fromEntries(heldLayers().map(id => [id, { ...state[id], enabled: false }])) });
    const forecasts = createForecastLayer({ document, fetchImpl: fetch.bind(window), inspect: 'Right-click or inspect',
        read() {
            const { opacity } = state.avalanche, area = bounds();
            if (!active || !isOn('avalanche') || opacity <= 0 || coverage.avalanche === false) return null;
            return { opacity, area: area && { center: map.getCenter(), bounds: area }, summit: subject(),
                outlineOnly: slopeOwnsFill(drawnState().slope, coverage.slope, layerZoom(map.getZoom())) };
        },
        onChange() { if (active) announce(); } });
    forecasts.adopt(readForecastCooldowns(previous?.statuses.avalanche?.providerCooldowns));
    const drawn = (id: string) => isOn(id) && state[id].opacity > 0 && (id !== 'land' || landTypes.length > 0) && (id !== 'strava' || stravaSports.length > 0);
    const announce = () => {
        // Opening the menu or changing opacity can replay the last tile error
        // while the browser still owns the permission prompt.
        const visible: Record<string, OverlayStatus> = { ...statuses, avalanche: forecasts.status() };
        for (const [id, { name }] of Object.entries(ACCESS)) {
            if (!drawn(id)) {
                // With no raster source there can be no completion or retry.
                // Keep provider cooldowns intact for the next visible load.
                visible[id] = { ...visible[id], permission: false, stravaPage: false, pending: false, retry: false, error: false, message: '' };
            } else if (access[id] === 'pending') {
                visible[id] = { ...visible[id], permission: true, pending: true, retry: true, error: false, message: `Waiting for ${name} access…` };
            } else if (access[id] === 'denied' && visible[id].permission) {
                // The same replay must not erase the answer to the last prompt.
                visible[id] = { ...visible[id], message: `${name} access not granted.` };
            }
        }
        forecasts.draw(engine.avalanche);
        onView({ state: Schema.mapOverlayState(state), landTypes: [...landTypes], carriers: [...carriers], stravaSports: [...stravaSports], layersOff, development, statuses: visible,
            coverage, zoom, snotelAllowed, slopeSource, slopeSettingsFailed, customCount: custom.snapshot().custom.length, customCredits: custom.credits() });
    };
    const updateStatus = (id: string, patch: OverlayStatus) => {
        statuses = { ...statuses, [id]: { ...statuses[id], ...patch } };
        if (active) announce();
    };
    const engine = createTerrainOverlays({ map, maplibre, document, slopeSource, onSlopeSourceRetry: () => slopeReader.refresh(), beforeLayer: renderer.basemaps.beforeOverlay, post(type, detail = {}) {
        if (!active) return;
        if (type === 'layerStatus') {
            const next = readLayerStatus(detail);
            if (next && next.revision === revision && state[next.id] && isOn(next.id)) {
                const current = statuses[next.id];
                if (next.id === 'slope') {
                    const limits = acceptSlopeStatus(current.providerCooldowns, next, slopeSource);
                    if (limits) updateStatus('slope', { ...next, ...limits } as OverlayStatus);
                    return;
                }
                updateStatus(next.id, { ...next, retryAt: next.id === 'land' ? next.retryAt : Math.max(current.retryAt ?? 0, next.retryAt),
                    providerCooldowns: mergeLandCooldowns(current.providerCooldowns, next.providerCooldowns) } as OverlayStatus);
            }
        } else if (type === 'layerCapture') capture = sentinelTarget(detail.target);
        else if (type === 'customLayerStatus' && typeof detail.id === 'string') custom.status(detail.id, detail.status as Parameters<typeof custom.status>[1]);
        else if (type === 'customTaskReply') custom.taskReply(detail);
    } });
    const custom = createCustomOverlayControl({ win: window, list, readView: () => ({
        center: map.getCenter(), zoom: map.getZoom(), bounds: bounds() ?? undefined,
    }), onChange: () => { if (active) apply(); } });
    custom.mode(true);
    const metadata = createSnowDepthMetadata({ onStatus(next) {
        updateStatus('snow', { ...next, retryAt: Math.max(next.metadataRetryAt, statuses.snow.retryAt ?? 0) });
        if (next.metadataRetryAt > Date.now()) apply(false);
    } });
    const snapshot = () => ({ state: drawnState(), landTypes, carriers, stravaSports, capture, revision, menuOpen, ...custom.snapshot(),
        cooldowns: Object.fromEntries(Schema.MAP_OVERLAY_IDS.map(id => [id, statuses[id].retryAt])),
        landCooldowns: statuses.land.providerCooldowns, slopeCooldowns: statuses.slope.providerCooldowns });
    const apply = (inspectionChanged = true) => {
        if (!active) return;
        revision++;
        engine.update(snapshot());
        if (inspectionChanged) {
            const key = JSON.stringify([drawnState(), landTypes, carriers, zoom, coverage]);
            if (key !== inspectionKey) { inspectionKey = key; notifyLayerInspection(document); }
        }
        forecasts.update();
        announce();
    };
    const save = () => {
        const preferences = Schema.mapOverlayPreferences({ ...Object.fromEntries(Schema.MAP_OVERLAY_IDS.map(id => [id, state[id].opacity])), landTypes, carriers, stravaSports });
        void settings.set({ bpbMapOverlayOpacityV1: preferences }).catch(() => {});
    };
    const updateSnowMetadata = () => metadata.update(active && isOn('snow') && state.snow.opacity > 0 && coverage.snow !== false && zoom >= OVERLAY_MIN_ZOOM);
    const slopeReader = watchSlopeSource(settings, (next, failed) => {
        slopeSource = next;
        // Clear the old provider's message with its tiles. The engine reports
        // the new one's state, including a deadline it still has to wait out.
        statuses.slope = { ...statuses.slope, pending: false, partial: false, error: false, retry: false, message: '',
            retryAt: next && statuses.slope.providerCooldowns?.[next] || 0 };
        engine.slopeSource(next, failed);
        if (active) announce();
    });
    const removeSettingsLink = installSettingsLink({ win: window, selector: 'a[data-bpb-map-settings]', active: () => active,
        action: trustedActions.ACTIONS.MAP_SETTINGS, type: 'OPEN_MAP_SETTINGS',
        onResult: ok => { slopeSettingsFailed = !ok; announce(); } });
    const unregister = registerLayerInspection(document, { at(point) {
        if (!active) return null;
        const rect = renderer.canvas.getBoundingClientRect();
        if (point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom) return null;
        // A tab can resume an unfinished read after a tile has reported a
        // new cooldown. Keep the selected layers fixed and read live statuses.
        return { state: Schema.mapOverlayState(drawnState()), landTypes: [...landTypes], carriers: [...carriers], get statuses() { return statuses; }, zoom, coverage, avalanche: forecasts.lookup() };
    } });
    const sendStations = () => markers.replace(map, isOn('snotel') && active ? stations : []);
    const cancelStationRead = () => {
        clearTimeout(stationTimer); stationOwner?.abort(); stationOwner = null; stationViewKey = '';
    };
    const cancelStations = () => { cancelStationRead(); reveal.cancel(); };
    const clearNearby = () => { nearbyId = null; nearbyReady = false; selectable.clear(); postSnow({ type: 'cancel' }); };
    const loadNearby = () => {
        if (!active || !isOn('snotel') || !subject() || !cardAvailable || nearbyId !== null || nearbyReady) return;
        // Distinguish this reader from earlier subjects and rebuilt renderers.
        nearbyId = crypto.getRandomValues(new Uint32Array(1))[0] + 1;
        postSnow({ type: 'get', requestId: nearbyId });
    };
    const loadStations = async (allowReveal = false, retry = false) => {
        const area = bounds();
        if (!active || !snotelAllowed || !isOn('snotel') || !area || (statuses.snotel.retryAt ?? 0) > Date.now()) return;
        const key = area.map(value => value.toFixed(5)).join('/');
        if (!retry && key === stationViewKey) return;
        cancelStations(); stationViewKey = key;
        const owner = new AbortController(); stationOwner = owner;
        updateStatus('snotel', { pending: true, error: false, message: 'Loading stations…' });
        loadNearby();
        try {
            const catalog = await client.stations({ signal: owner.signal });
            if (stationOwner !== owner || !active) return;
            const visible = viewportStations(catalog, area);
            const center = renderer.camera().center;
            const nearby = allowReveal && !visible.length
                ? nearbySnotelStations(catalog, { latitude: center.lat, longitude: center.lon }) : visible;
            stations = nearby.length > 50 ? [] : readSnotelMapStations(nearby) ?? [];
            sendStations();
            updateStatus('snotel', { pending: false, retry: false, saved: false, count: stations.length, overflow: nearby.length > 50,
                message: nearby.length > 50 ? 'More than 50 stations. Zoom in.' : stations.length ? stations.length + ' stations in view.' : 'No SNOTEL stations in view.' });
            if (allowReveal && stations.length) reveal.show(stations);
        } catch (error) {
            if (stationOwner !== owner || !active) return;
            const retryAt = (error as { retryAt?: number })?.retryAt ?? 0;
            stations = viewportStations(stations, area); sendStations();
            updateStatus('snotel', { pending: false, error: true, retry: true, retryAt, count: stations.length, saved: stations.length > 0,
                message: stations.length ? 'Showing loaded locations.' : 'Couldn’t load station locations.' });
        } finally { if (stationOwner === owner) stationOwner = null; }
    };
    const refresh = () => {
        if (!active) return;
        const area = bounds();
        coverage = mapOverlayCoverage(area) ?? {};
        zoom = layerZoom(map.getZoom());
        const land = publicLandInfo(area);
        statuses.land = { ...statuses.land, ...land, guidanceKeys: land.guidanceKeys.filter((key): key is string => !!key) };
        for (const id of Schema.MAP_OVERLAY_IDS) {
            if (coverage[id] === false && state[id].enabled) { state[id].enabled = false; }
        }
        if (!state.snotel.enabled) { cancelStations(); clearNearby(); stations = []; sendStations(); }
        updateSnowMetadata(); apply(); engine.refresh();
        clearTimeout(stationTimer);
        if (state.snotel.enabled) stationTimer = setTimeout(() => { void loadStations(); }, 300);
    };
    const moved = (event: { originalEvent?: unknown }) => {
        cancelStationRead(); if (event.originalEvent) reveal.cancel(); custom.cancelTasks();
    };
    const error = (event: MapErrorEvent) => {
        if (active && 'sourceId' in event && typeof event.sourceId === 'string') engine.tileError(event.sourceId, event.error);
    };
    map.on('movestart', moved); map.on('error', error);
    const handle = (event: MessageEvent) => {
        const data = event.data;
        if (!active || event.source !== window || event.origin !== location.origin || !data) return;
        if (data.__bpbPeakSnow === true && data.dir === 'toPage') {
            if (data.type === 'availability') {
                cardAvailable = data.enabled === true;
                if (cardAvailable) { nearbyId = null; loadNearby(); }
                else { clearNearby(); sendStations(); }
            }
            if (data.type === 'stations' && nearbyId !== null && data.requestId === nearbyId) {
                nearbyId = null;
                const next = readSnotelMapStations(data.stations);
                if (next) { nearbyReady = true; selectable = new Set(next.map(station => station.id)); sendStations(); }
            }
        }
        if (data.__bpbTerrain === true && data.dir === 'toCS' && data.type === 'customTask' && data.mapId === custom.mapId) {
            void engine.customTask(data);
        }
    };
    window.addEventListener('message', handle);
    if (subject()) postSnow({ type: 'availability' });
    // Strava lets tiles through once its own page has been opened, in any tab.
    // Coming back is the moment to look again; nothing polls while it is away.
    const pageReturn = watchPageReturn(window, () => {
        const status = statuses.strava;
        if (active && drawn('strava') && status.stravaPage && !status.pending && (status.retryAt ?? 0) <= Date.now()
            && !mapLayerNeedsZoom('strava', zoom)) engine.action({ id: 'strava', action: 'retry' });
    }, STRAVA_RETURN_GAP_MS);
    const suspend = () => {
        active = switchesRead = false; cancelStations(); clearNearby(); markers.clear(); metadata.update(false); custom.suspend(); forecasts.suspend(); engine.suspend();
    };
    if (previousCustom) custom.adopt(previousCustom);
    return {
        refresh, suspend,
        resume() { active = true; slopeReader.refresh(); refresh(); },
        /** Null when settings could not be read. `current` is false while these
         *  are the ones from before this page was cached. */
        preferences(next: SettingsData | null, current = true) {
            if (next) {
                snotelAllowed = next.showSnotel;
                if (!snotelAllowed) state.snotel.enabled = false;
                development = next.developmentInstall;
            }
            layersOff = experimentalLayersOff(next); switchesRead = current;
            if (current) for (const id of layersOff) { state[id].enabled = false; access[id] = undefined; }
            if (next && !touched) {
                const { landTypes: savedTypes, carriers: savedCarriers, stravaSports: savedSports, ...opacity } = Schema.mapOverlayPreferences(next.bpbMapOverlayOpacityV1 ?? undefined);
                landTypes = savedTypes; carriers = savedCarriers; stravaSports = savedSports;
                state = Schema.mapOverlayState(Object.fromEntries(Schema.MAP_OVERLAY_IDS.map(id => [id, { ...state[id], opacity: (opacity as Record<string, number>)[id] }])));
            }
            refresh();
        },
        setOpen(value: boolean) { menuOpen = value; slopeSettingsFailed = false; apply(false); },
        select(id: string, enabled: boolean) {
            if (!active || !state[id] || coverage[id] === false || id === 'snotel' && !snotelAllowed || layersOff.includes(id)) return;
            state[id].enabled = enabled; touched = true;
            if (access[id] === 'denied') access[id] = undefined;
            if (!enabled) {
                if (id === 'snotel') { cancelStations(); clearNearby(); stations = []; sendStations(); }
                updateStatus(id, { pending: false, error: false, retry: false, stravaPage: false, message: '' });
            }
            updateSnowMetadata(); apply();
            if (enabled && id === 'snotel') void loadStations(true);
        },
        opacity(id: string, value: number) {
            if (!active || !state[id] || !Number.isFinite(value)) return;
            state[id].opacity = (Schema.mapOverlayPreferences({ [id]: value }) as Record<string, unknown>)[id] as number; touched = true; updateSnowMetadata(); apply();
        },
        save,
        landTypes(value: string[]) {
            if (!active) return;
            landTypes = Schema.mapLandTypes(value); touched = true; if (access.land === 'denied') access.land = undefined;
            updateStatus('land', { pending: false, error: false, partial: false, permission: false, message: '', retry: false, retryAt: 0 });
            apply(); save();
        },
        carriers(value: string[]) {
            if (!active) return;
            carriers = Schema.mapCarriers(value); touched = true;
            // The carriers share one host, so a deadline outlives the choice.
            if ((statuses.cell.retryAt ?? 0) <= Date.now()) statuses = { ...statuses, cell: {} };
            apply(); save();
        },
        stravaSports(value: string[]) {
            if (!active) return;
            stravaSports = readStravaSports(value); touched = true;
            const status = statuses.strava;
            // A limit or missing access holds for every sport. Other failures belong to the last choice.
            if (!status.permission && !status.stravaPage && (status.retryAt ?? 0) <= Date.now()) {
                updateStatus('strava', { pending: false, error: false, partial: false, retry: false, message: '', failedSports: [] });
            }
            apply(); save();
        },
        capture(id: string) { if (active) engine.action({ id: 'sentinel', action: 'capture', capture: id }); },
        retry(id: string, event: MouseEvent) {
            const status = id === 'avalanche' ? forecasts.status() : statuses[id];
            if (!event.isTrusted || !active || !state[id] || !isOn(id) || status.pending || (status.retryAt ?? 0) > Date.now()) return;
            if (id === 'cell' && !carriers.length) return;
            const gate = ACCESS[id];
            if (gate && (!drawn(id) || access[id] === 'pending')) return;
            if (status.stravaPage) openStravaHeatmap(window);
            else if (gate && status.permission) {
                const permission = (globalThis.browser || chrome).permissions.request(gate.permission);
                access[id] = 'pending';
                announce();
                void permission.catch(() => false).then(ok => {
                    access[id] = ok ? undefined : 'denied';
                    if (!active || !drawn(id)) return;
                    updateStatus(id, { pending: false, permission: !ok, error: !ok, retry: true, message: ok ? rasterLoadingText(id, null) : `${gate.name} access not granted.` });
                    if (ok) engine.action({ id, action: 'granted' });
                });
            } else if (id === 'avalanche') forecasts.retry();
            else if (id === 'snotel') void loadStations(false, true);
            else {
                if (id === 'snow') metadata.retry();
                engine.action({ id, action: 'retry' });
            }
        },
        subjectChanged() { cardAvailable = false; clearNearby(); sendStations(); postSnow({ type: 'availability' }); if (active) announce(); },
        basemapChanged: engine.basemapChanged,
        customSelection: () => custom.snapshot().custom,
        dispose() {
            active = false; pageReturn.dispose(); slopeReader.dispose(); removeSettingsLink(); cancelStations(); clearNearby(); markers.clear(); unregister(); metadata.dispose();
            window.removeEventListener('message', handle); map.off('movestart', moved); map.off('error', error);
            custom.dispose(); forecasts.dispose(); engine.dispose();
        },
    };
}
