// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as maplibre from 'maplibre-gl';
import { createTerrainOverlays } from '../../terrain/terrain-overlays.ts';
import { settings, type SettingsData } from '../../settings/settings.ts';
import { settingsSchema as schema } from '../../settings/settings-schema.ts';
import { createMapLayerControl } from '../map-layer-control.ts';
import { mapOverlayCoverage, publicLandInfo, SLOPE_BANDS, OVERLAY_MIN_ZOOM } from '../map-overlay-providers.ts';
import { landCoverage } from '../canadian-land.ts';
import { createSnowDepthMetadata, SNOW_DEPTH_LEGEND } from '../snow-depth.ts';
import { readLayerStatus } from '../map-layer-protocol.ts';
import type { LayerStatus } from '../map-layer-inspection.ts';

export const STANDALONE_LAYERS = ['snow', 'slope', 'land'] as const;
type StandaloneLayer = typeof STANDALONE_LAYERS[number];
const supported = (id: string): id is StandaloneLayer => STANDALONE_LAYERS.some(layer => layer === id);
export function standaloneCoverage(box: number[]) {
    const coverage = mapOverlayCoverage(box);
    const regions = landCoverage(box);
    return { snow: coverage?.snow === true, slope: coverage?.slope === true, land: regions.includes('us') || regions.includes('ab') };
}

export function createPeakMapOverlays(map: maplibre.Map, closeInspector: () => void, showCredits: (credits: string[]) => void) {
    const doc = map.getContainer().ownerDocument;
    let local = schema.mapOverlayPreferences();
    let state = schema.mapOverlayState(), statuses: Record<string, LayerStatus & { providerCooldowns?: Record<string, number> }> = {}, snowInfo: LayerStatus = {};
    let revision = 0, suspended = false, disposed = false, ready = false;
    let renderer: ReturnType<typeof createTerrainOverlays> | null = null;
    const slope = { legend: 'USGS 3DEP · Estimated slope angle', legendEntries: SLOPE_BANDS.map(band => ({
        label: band.to === 91 ? '≥45°' : `${band.from}–${band.to}°`, color: `rgb(${band.color.join(',')})`,
    })) };
    const packed = () => ({ ...local, ...Object.fromEntries(STANDALONE_LAYERS.map(id => [id, state[id].opacity])), landTypes: local.landTypes });
    const commit = () => { if (ready) void settings.set({ bpbMapOverlayOpacityV1: packed() }).catch(() => {}); };
    const control = createMapLayerControl({ document: doc,
        onToggle(id, enabled) {
            if (!ready || suspended || !supported(id)) return;
            closeInspector(); state = { ...state, [id]: { ...state[id], enabled } }; sync();
        },
        onOpacity(id, opacity) {
            if (!ready || suspended || !supported(id)) return;
            closeInspector(); state = schema.mapOverlayState({ ...state, [id]: { ...state[id], opacity } }); sync();
        },
        onCommit: commit,
        onLandTypes(types) {
            if (!ready || suspended) return;
            closeInspector(); local = { ...local, landTypes: schema.mapLandTypes(types) }; sync(); commit();
        },
        onRetry(id) {
            if (!ready || suspended || !supported(id)) return;
            if (id === 'snow' && !statuses.snow?.pending) metadata.retry();
            renderer?.action({ id, action: 'retry' });
        },
        onOpen(open) { if (open) closeInspector(); },
    });
    control.element.dataset.standalone = 'true';
    doc.body.append(control.element);
    const metadata = createSnowDepthMetadata({ onStatus(info) { snowInfo = info; paint(); } });
    const box = () => map.getBounds().toArray().flat();
    function paint() {
        if (disposed) return;
        const bounds = box();
        control.element.hidden = !ready || suspended;
        control.position(map.getContainer().getBoundingClientRect());
        const coverage = standaloneCoverage(bounds), zoom = map.getZoom() + 1;
        const land = publicLandInfo(bounds, { includeBC: false });
        const visible = (id: StandaloneLayer) => ready && !suspended && coverage[id] && state[id].enabled && state[id].opacity > 0 && zoom >= OVERLAY_MIN_ZOOM;
        showCredits([...(visible('snow') ? ['noaa'] : []), ...(visible('slope') ? ['slope'] : []), ...(visible('land') && local.landTypes.length ? land.guidanceKeys : [])]);
        control.render({
            available: [...STANDALONE_LAYERS], coverage, state,
            landTypes: local.landTypes, zoom: map.getZoom() + 1, theme: doc.documentElement.dataset.bpbTheme,
            statuses: {
                snow: { ...statuses.snow, legend: SNOW_DEPTH_LEGEND, ...snowInfo,
                    pending: statuses.snow?.pending || snowInfo.metadataPending, retry: true },
                slope: { ...statuses.slope, ...slope },
                land: { ...statuses.land, ...publicLandInfo(bounds, { includeBC: false }) },
            },
        });
    }
    function sync() {
        if (disposed || suspended) return;
        const zoom = map.getZoom() + 1;
        metadata.update(ready && state.snow.enabled && state.snow.opacity > 0 && zoom >= OVERLAY_MIN_ZOOM && standaloneCoverage(box()).snow);
        renderer?.update({
            revision: ++revision, state, landTypes: local.landTypes, landCooldowns: statuses.land?.providerCooldowns,
            cooldowns: Object.fromEntries(STANDALONE_LAYERS.map(id => [id, statuses[id]?.retryAt || 0])),
        });
        paint();
    }
    const attach = () => {
        renderer?.dispose(); renderer = null;
        if (disposed || suspended) return;
        renderer = createTerrainOverlays({ map, maplibre, document: doc, includeBC: false,
            post(type, detail) {
                if (type !== 'layerStatus') return;
                const next = readLayerStatus(detail);
                if (!next || !supported(next.id) || next.revision !== revision) return;
                statuses = { ...statuses, [next.id]: next }; paint();
            },
        });
        sync();
    };
    const moved = () => {
        if (suspended || disposed) return;
        renderer?.refresh(); paint();
        metadata.update(ready && state.snow.enabled && state.snow.opacity > 0
            && map.getZoom() + 1 >= OVERLAY_MIN_ZOOM && standaloneCoverage(box()).snow);
    };
    const apply = (preference: SettingsData) => {
        const next = schema.mapOverlayPreferences(preference.bpbMapOverlayOpacityV1);
        ready = true;
        if (JSON.stringify(local) !== JSON.stringify(next) || revision === 0) closeInspector();
        local = next;
        state = schema.mapOverlayState(Object.fromEntries(STANDALONE_LAYERS.map(id => [id, {
            ...state[id], opacity: (local as unknown as Record<StandaloneLayer, number>)[id],
        }])));
        sync();
    };
    map.on('style.load', attach);
    map.on('moveend', moved);
    map.on('resize', paint);
    const theme = new MutationObserver(paint);
    theme.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-bpb-theme'] });
    paint();
    return {
        apply, close: control.close,
        suspend() { suspended = true; metadata.update(false); control.close(); renderer?.suspend(); paint(); },
        resume() { suspended = false; if (map.isStyleLoaded()) attach(); else sync(); },
        dispose() {
            disposed = true; theme.disconnect(); metadata.dispose(); control.dispose(); renderer?.dispose();
            map.off('style.load', attach); map.off('moveend', moved); map.off('resize', paint);
        },
    };
}
