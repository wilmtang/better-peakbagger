// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';
import { experimentalLayersOff } from '../settings/experimental-features.ts';
import { settings, type SettingsData } from '../settings/settings.ts';
import { createSnotelClient, type SnotelClient, type SnotelStorage } from '../snow/snotel-client.ts';
import { readSnotelMapStations } from '../snow/snotel-map-data.ts';
import { nearbySnotelStations } from '../snow/snotel-data.ts';
import { mountPeakSnow } from '../snow/peak-snow.ts';
import { overlayBounds, viewportStations } from './map-overlay-providers.ts';
import { createPageLifecycle } from '../ui/page-lifecycle.ts';
import { readLayerSnapshot } from './map-layer-protocol.ts';
import { readBCTileCoordinates } from './bc-land-client.ts';
import { readStravaCoordinates, readStravaSport } from './strava-heatmap.ts';
import { watchSlopeSource } from './slope-source.ts';
import { installSettingsLink } from '../ui/settings-link.ts';
import { trustedActions } from '../background/trusted-actions.ts';

export const OVERLAY_PREFERENCES_KEY = 'bpbMapOverlayOpacityV1';

// Each permissioned tile source, as the page and the worker name it. The page
// chooses among these rows and supplies coordinates; it never names a URL.
const TILE_BROKERS = [
    { tile: 'bcTile', get: 'BC_LAND_TILE_GET', cancel: 'BC_LAND_TILE_CANCEL', coordinates: readBCTileCoordinates,
        fields: (message: { landTypes?: unknown }) => ({ landTypes: Schema.mapLandTypes(message.landTypes) }),
        permission: 'bcPermission', selector: '[data-bpb-bc-permission="true"]', request: 'BC_LAND_PERMISSION_REQUEST',
        granted: 'BC_LAND_PERMISSION_GRANTED', page: 'bc-land/access.html' },
    { tile: 'stravaTile', get: 'STRAVA_TILE_GET', cancel: 'STRAVA_TILE_CANCEL', coordinates: readStravaCoordinates,
        fields: (message: { sport?: unknown }) => ({ sport: readStravaSport(message.sport) }),
        permission: 'stravaPermission', selector: '[data-bpb-strava-permission="true"]', request: 'STRAVA_PERMISSION_REQUEST',
        granted: 'STRAVA_PERMISSION_GRANTED', page: 'strava-heatmap/access.html' },
];

export interface MapLayerBridgeOptions {
    ownerWindow?: Window & typeof globalThis;
    storage?: SnotelStorage | null;
    client?: SnotelClient;
}

export interface MapLayerBridge {
    client: SnotelClient;
    dispose(): void;
}

export function installMapLayerBridge({ ownerWindow = window, storage = chrome.storage.local,
    client = createSnotelClient({ storage }) }: MapLayerBridgeOptions = {}): MapLayerBridge {
    const post = (detail: Record<string, unknown>) => ownerWindow.postMessage({ __bpbMapLayers: true, dir: 'toPage', ...detail }, ownerWindow.location.origin);
    let allowed = false, layersOff: readonly string[] = experimentalLayersOff(null), active = true, revision = 0, controller: AbortController | null = null, preferences = Schema.mapOverlayPreferences(), retryAt = 0;
    let handoff: ReturnType<typeof readLayerSnapshot> = null, settingsReady = false, preferencesReady = false, preferencesRevision = 0;
    let unitSettings: SettingsData = Schema.clean({});
    let slopeSource: SlopeProvider | null = null, slopeSourceFailed = false;
    const tileRequests = new Map<string, string>(); // Request ID to its broker's cancel message.
    const cancelTiles = () => {
        for (const [requestId, type] of tileRequests) void chrome.runtime.sendMessage({ type, requestId }).catch(() => {});
        tileRequests.clear();
    };
    const cancel = () => { revision++; controller?.abort(); controller = null; };
    // Unknown settings are not an opt-out: clearing a handoff here loses the
    // user's selection before the strict read can authorize station requests.
    const announce = () => {
        if (active && settingsReady && preferencesReady) post({
            type: 'preferences', preferences, snotel: allowed, layersOff, development: unitSettings.developmentInstall,
            units: unitSettings.units, elevationUnits: unitSettings.elevationUnits,
            slopeSource, slopeSourceFailed, mapSettingsUrl: chrome.runtime?.getURL?.('options/options.html#map-chart-map'),
        });
    };
    const handler = async (event: MessageEvent) => {
        const data = event.data as Record<string, unknown> | null | undefined;
        if (event.source !== ownerWindow || event.origin !== ownerWindow.location.origin || !data
            || data.__bpbMapLayers !== true || data.dir !== 'toCS' || !active) return;
        if (data.type === 'preferences') { announce(); return; }
        // The page can ask for another read, never for a particular source.
        if (data.type === 'slopeSource') { slopeReader.refresh(); return; }
        const broker = TILE_BROKERS.find(item => item.tile === data.type);
        if (broker) {
            const message = data.message as { type?: unknown; requestId?: unknown; coordinates?: unknown; landTypes?: unknown; sport?: unknown } | null | undefined;
            if (!message || message.type !== broker.get && message.type !== broker.cancel
                || typeof message.requestId !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(message.requestId)) return;
            const { requestId } = message, get = message.type === broker.get, reply = `${broker.tile}Reply`;
            const coordinates = broker.coordinates(message.coordinates);
            if (get && !coordinates) return;
            if (get) tileRequests.set(requestId, broker.cancel); else tileRequests.delete(requestId);
            try {
                const answer: unknown = await chrome.runtime.sendMessage({ type: message.type, requestId, coordinates, ...broker.fields(message) });
                if (active && get) post({ type: reply, requestId, reply: answer });
            } catch { if (active) post({ type: reply, requestId, reply: { ok: false } }); }
            finally { tileRequests.delete(requestId); }
            return;
        }
        if (data.type === 'handoffState') { handoff = readLayerSnapshot(data.snapshot); return; }
        if (data.type === 'save') {
            preferencesRevision++;
            preferences = Schema.mapOverlayPreferences(data.preferences);
            try { await settings.set({ [OVERLAY_PREFERENCES_KEY]: preferences }); } catch { /* Paint works without storage. */ }
            return;
        }
        if (data.type === 'cancel') { cancel(); return; }
        const bounds = overlayBounds(data.bounds);
        if (data.type !== 'stations' || !allowed || !bounds || typeof data.requestId !== 'number'
            || !Number.isSafeInteger(data.requestId) || data.requestId < 1) return;
        cancel(); const owner = revision, requestId = data.requestId;
        if (retryAt > Date.now()) { post({ type: 'stations', requestId, error: true, retryAt }); return; }
        controller = new AbortController();
        try {
            // The complete national catalog is fetched once. The viewport never
            // reaches NRCS and only a bounded public subset crosses worlds.
            const catalog = await client.stations({ signal: controller.signal });
            const visible = viewportStations(catalog, bounds);
            const nearby = data.reveal === true && visible.length === 0;
            // Explicit activation may reveal the nearest stations within 50 km.
            // Ordinary pan/refresh requests remain bounded to the visible map.
            const candidates = nearby ? nearbySnotelStations(catalog, {
                latitude: (bounds[1] + bounds[3]) / 2,
                longitude: (((bounds[0] + bounds[2]) / 2 + 180) % 360 + 360) % 360 - 180,
            }) : visible;
            if (owner !== revision || !active || !allowed) return;
            const stations = candidates.length <= 50 ? readSnotelMapStations(candidates) : [];
            if (!stations) throw new Error('Invalid stations.');
            post({ type: 'stations', requestId, stations, nearby, overflow: visible.length > 50 });
        } catch (error) {
            const err = error && typeof error === 'object' ? error as { name?: unknown; code?: unknown; retryAt?: unknown } : null;
            if (owner !== revision || err?.name === 'AbortError') return;
            if (err?.code === 'rate-limit') {
                retryAt = Math.max(retryAt, (typeof err.retryAt === 'number' && err.retryAt) || Date.now() + 300000);
            }
            post({ type: 'stations', requestId, error: true, retryAt });
        } finally { if (owner === revision) controller = null; }
    };
    const slopeReader = watchSlopeSource(settings, (next, failed) => { slopeSource = next; slopeSourceFailed = failed; announce(); });
    const removeSettingsLink = installSettingsLink({ win: ownerWindow, selector: 'a[data-bpb-map-settings]', active: () => active,
        action: trustedActions.ACTIONS.MAP_SETTINGS, type: 'OPEN_MAP_SETTINGS', onResult: ok => post({ type: 'mapSettings', ok }) });
    ownerWindow.addEventListener('message', handler);
    let permissionPending = false;
    const allowTiles = (event: MouseEvent) => {
        const target = event.target as { closest?: (selector: string) => Element | null } | null;
        const broker = TILE_BROKERS.find(item => target?.closest?.(item.selector));
        if (!event.isTrusted || !active || permissionPending || !broker) return;
        const type = broker.permission;
        permissionPending = true; post({ type, pending: true });
        // Call synchronously from the trusted DOM click, not a postMessage task.
        void chrome.runtime.sendMessage({ type: broker.request }).then((reply: { ok?: unknown; code?: unknown } | undefined) => {
            if (active) post({ type, ok: reply?.ok === true, setup: reply?.code === 'permission-setup-opened' });
        }, () => { if (active) post({ type, ok: false }); }).finally(() => { permissionPending = false; });
    };
    ownerWindow.document.addEventListener('click', allowTiles, true);
    const permissionGranted = (message: unknown, sender: chrome.runtime.MessageSender) => {
        const payload = message as { type?: unknown } | null | undefined;
        const broker = TILE_BROKERS.find(item => item.granted === payload?.type);
        if (!active || !broker || sender.id !== chrome.runtime.id || !sender.url) return;
        try {
            const source = new URL(sender.url), expected = new URL(chrome.runtime.getURL(broker.page));
            if (source.protocol === expected.protocol && source.host === expected.host && source.pathname === expected.pathname) post({ type: broker.permission, ok: true });
        } catch { /* A web page cannot acknowledge a permission decision. */ }
    };
    chrome.runtime?.onMessage?.addListener(permissionGranted);
    const navigation = (event: MouseEvent) => {
        if (!event.isTrusted || !active || !handoff) return;
        const link = (event.target as { closest?: (selector: string) => HTMLAnchorElement | null } | null)?.closest?.('a[href]');
        if (!link) return;
        let target: URL;
        try { target = new URL(link.href); } catch { return; }
        if (target.origin !== ownerWindow.location.origin || !/\/map\/bigmap\.aspx$/i.test(target.pathname)) return;
        void chrome.runtime.sendMessage({ type: 'MAP_LAYERS_HANDOFF_PREPARE', destination: target.href, snapshot: handoff }).catch(() => {});
    };
    ownerWindow.document.addEventListener('click', navigation, true);
    if (/\/map\/bigmap\.aspx$/i.test(ownerWindow.location.pathname)) {
        void chrome.runtime.sendMessage({ type: 'MAP_LAYERS_HANDOFF_CONSUME' }).then((reply: { ok?: unknown; snapshot?: unknown } | undefined) => {
            const snapshot = reply?.ok ? readLayerSnapshot(reply.snapshot) : null;
            if (snapshot) post({ type: 'handoff', snapshot });
        }, () => {});
    }
    let settingsRevision = 0;
    const readSwitches = (next: SettingsData) => {
        unitSettings = next; settingsReady = true; layersOff = experimentalLayersOff(next);
        allowed = next.showSnotel === true; if (!allowed) cancel();
        announce();
    };
    const unsubscribe = settings.subscribe(next => {
        const stored = (next as Record<string, unknown>)[OVERLAY_PREFERENCES_KEY];
        if (stored != null) preferences = Schema.mapOverlayPreferences(stored);
        settingsRevision++; readSwitches(next);
    }, () => {}); // The second callback asks for every change, also one back to the value first read.
    const read = () => {
        const started = ++settingsRevision, current = () => active && started === settingsRevision;
        void settings.requireCurrent().then(next => { if (current()) readSwitches(next); },
            // The last known switches still hold, or each one's default before any read.
            () => { if (current()) { settingsReady = true; announce(); } });
    };
    read();
    void settings.preferences(OVERLAY_PREFERENCES_KEY).then(next => {
        if (preferencesRevision === 0) preferences = Schema.mapOverlayPreferences((next as Record<string, unknown>)[OVERLAY_PREFERENCES_KEY]);
    }, () => {}).finally(() => { preferencesReady = true; announce(); });
    const lifecycle = createPageLifecycle({ ownerWindow,
        onSuspend: () => { active = settingsReady = false; cancel(); cancelTiles(); },
        // A cached page heard no settings changes. Say nothing until they are read again.
        onResume: () => {
            active = true; slopeReader.refresh(); read();
        },
        onDispose: () => {
            active = false; cancel(); cancelTiles(); unsubscribe(); slopeReader.dispose(); removeSettingsLink(); client.clear();
            ownerWindow.removeEventListener('message', handler);
            ownerWindow.document.removeEventListener('click', navigation, true);
            ownerWindow.document.removeEventListener('click', allowTiles, true);
            chrome.runtime?.onMessage?.removeListener(permissionGranted);
        },
    });
    return { client, dispose: () => lifecycle.dispose() };
}

if (typeof window !== 'undefined') {
    const bridge = installMapLayerBridge();
    if (/\/peak\.aspx$/i.test(location.pathname)) mountPeakSnow({ client: bridge.client });
}
