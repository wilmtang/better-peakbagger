// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — enhance Peakbagger's Full Screen Map: preserve native
// tracks and interactions while styling GPS routes, and add the shared 3D view
// to route maps and summit-focused peak maps.
// Runs in MAIN world because the Leaflet map and layers are page-owned globals.

// Peakbagger's page owns Leaflet and its layers; they have no declarations here.
type PageOwned = ReturnType<typeof JSON.parse>;
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { themeResolve as ThemeResolve } from '../theme/theme-resolve.ts';
import { gpxMetrics } from '../gpx/gpx-metrics.ts';
import { terrainBasemap } from '../terrain/terrain-basemap.ts';
import { peakMarkers } from './peak-markers.ts';
import { terrainCompass as TerrainCompass } from '../terrain/terrain-compass.ts';
import { terrainCoordinator as TerrainCoordinator } from '../terrain/terrain-coordinator.ts';
import { terrainFailure as TerrainFailure } from '../terrain/terrain-failure.ts';
import { mapFrameLifecycle as MapFrameLifecycle } from '../gpx/map-frame-lifecycle.ts';
import { pageLifecycle as PageLifecycle } from '../ui/page-lifecycle.ts';

// Kept as an IIFE for early-exit control flow (non-Full-Screen-Map pages);
// dependencies are ES imports and the module publishes no globals.
(() => {
    'use strict';

    const params = new URLSearchParams(location.search);
    const mapType = (params.get('t') || '').toUpperCase();
    if (!['A', 'G', 'P'].includes(mapType)) return;
    const isRouteMap = mapType === 'A' || mapType === 'G';

    // A Full Screen peak map has no route to discover. Its own URL, heading
    // link, and later Leaflet subject marker must agree before 3D is offered.
    // This mirrors the fail-closed identity checks on the embedded Peak page.
    const peakIdentity = (() => {
        if (mapType !== 'P') return null;
        const rawId = params.get('d');
        const id = typeof rawId === 'string' && /^-?\d{1,9}$/.test(rawId.trim())
            ? Number(rawId)
            : NaN;
        const lat = Number(params.get('cy'));
        const lon = Number(params.get('cx'));
        const nativeZoom = Number(params.get('z'));
        if (!Number.isInteger(id) || id === 0 || Math.abs(id) > 1e9
            || !Number.isFinite(lat) || Math.abs(lat) > 85.0511287
            || !Number.isFinite(lon) || Math.abs(lon) > 180
            || !Number.isFinite(nativeZoom) || nativeZoom < 0 || nativeZoom > 19) return null;

        const subjectLink = Array.from(document.querySelectorAll('a[href]')).find(link => {
            try {
                const url = new URL((link as HTMLAnchorElement).href, location.href);
                return url.origin === location.origin
                    && /\/peak\.aspx$/i.test(url.pathname)
                    && Number(url.searchParams.get('pid')) === id;
            } catch (error) { return false; }
        });
        const name = String(subjectLink && subjectLink.textContent || '').replace(/\s+/g, ' ').trim();
        if (!name || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) return null;
        return { id, name, lat, lon, focusZoom: Math.max(0, Math.min(18, nativeZoom - 1)) };
    })();
    if (mapType === 'P' && !peakIdentity) return;

    // Single-ascent maps ('A') show one track, so it is safe to recolor it to
    // the preferred route color. Group maps ('G') use color to tell climbers
    // apart, so only the width and the casing are applied there.
    const recolorTrack = mapType === 'A';

    const DEFAULT_STYLE = Schema.ROUTE_STYLE;
    let enhancedLayers = new WeakSet();
    // Our own casing underlays, keyed by the native track they sit behind, so
    // they are never mistaken for native tracks and are removed with them.
    let casings = new WeakMap();
    let casingLayers = new WeakSet();
    let originalTrackStyles = new WeakMap();
    let mouseoutHandlers = new WeakMap();
    const activeEnhancedLayers = new Set<PageOwned>();
    const activeCasings = new Set<PageOwned>();
    let routeStyle = { ...DEFAULT_STYLE };
    let activeMap: PageOwned = null;
    // The Leaflet map (and its L) can live in a same-origin child iframe, so
    // remember the window that owns them to build casings in the same realm.
    let activeMapWin: PageOwned = null;
    let activeMapFrame: PageOwned = null;
    let activeMapHandlers: PageOwned = null;
    let mapResizeObserver: PageOwned = null;
    let mapGeneration = 0;
    let retryTimer: PageOwned = null;
    // Peakbagger swaps basemaps with `map.off(); map.remove(); LeafletInit()`
    // inside the same window, which strips our layer listeners and fires no
    // frame event. Map discovery announces both halves on the map's window.
    // `mapsPlaceholder` still names the removed map until LeafletInit returns,
    // so a removed map must never be bound again.
    const removedMaps = new WeakSet<object>();
    let mapEventWin: PageOwned = null;

    // Peakbagger colors each group-map track to tell climbers apart. Read that
    // native color as #rrggbb so the 3D view can keep tracks distinct; #rgb and
    // rgb() forms are normalized, anything else returns null (frame falls back).
    const nativeTrackColor = (layer: PageOwned) => {
        const raw = layer && layer.options && typeof layer.options.color === 'string' ? layer.options.color.trim() : '';
        if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
        if (/^#[0-9a-f]{3}$/i.test(raw)) return '#' + raw.slice(1).split('').map((c: PageOwned) => c + c).join('').toLowerCase();
        const rgb = raw.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);
        if (rgb && rgb.slice(1).every((n: PageOwned) => Number(n) <= 255)) {
            return '#' + rgb.slice(1, 4).map((n: PageOwned) => Number(n).toString(16).padStart(2, '0')).join('');
        }
        return null;
    };

    // Group-track popups are native Peakbagger HTML. Carry only the ascent id
    // and plain-text label into the extension frame; the frame reconstructs
    // the link instead of trusting or forwarding page-owned markup.
    const nativeAscentLink = (layer: PageOwned) => {
        const popup = layer && layer._popup;
        if (!popup || !activeMapWin) return null;
        let content;
        try {
            content = typeof popup.getContent === 'function'
                ? popup.getContent()
                : (popup._content ?? popup.content);
        } catch (error) { return null; }

        let anchors: PageOwned = [];
        try {
            if (typeof content === 'string') {
                const parsed = new activeMapWin.DOMParser().parseFromString(content, 'text/html');
                anchors = Array.from(parsed.querySelectorAll('a[href]'));
            } else if (content && content.nodeType === 1) {
                anchors = [
                    ...(content.matches && content.matches('a[href]') ? [content] : []),
                    ...Array.from(content.querySelectorAll('a[href]'))
                ];
            }
        } catch (error) { return null; }
        if (anchors.length !== 1) return null;

        const anchor = anchors[0];
        const label = String(anchor.textContent || '').replace(/\s+/g, ' ').trim();
        let url;
        try { url = new URL(anchor.getAttribute('href'), activeMapWin.location.href); }
        catch (error) { return null; }
        const rawId = url.searchParams.get('aid');
        if (url.origin !== location.origin || !/\/climber\/ascent\.aspx$/i.test(url.pathname)
            || typeof rawId !== 'string' || !/^[1-9]\d{0,8}$/.test(rawId)
            || !label || label.length > 200 || /[\u0000-\u001f\u007f]/.test(label)) return null;
        return { id: Number(rawId), label };
    };

    const trackStyle = () => recolorTrack
        ? { color: routeStyle.color, weight: routeStyle.width }
        : { weight: routeStyle.width };

    const containsLine = (latLngs: PageOwned) => {
        if (!Array.isArray(latLngs) || !latLngs.length) return false;
        if (latLngs.length >= 2 && latLngs.every(point => point
            && Number.isFinite(point.lat) && Number.isFinite(point.lng))) return true;
        return latLngs.some(containsLine);
    };

    const isNativeTrack = (layer: PageOwned, L: PageOwned) => {
        if (!isRouteMap) return false;
        if (!layer || typeof layer.setStyle !== 'function' || typeof layer.getLatLngs !== 'function') return false;
        if (typeof L.Polyline !== 'function' || !(layer instanceof L.Polyline)) return false;
        if ((typeof L.Polygon === 'function' && layer instanceof L.Polygon) || layer.options?.fill === true) return false;
        if (!containsLine(layer.getLatLngs())) return false;

        // Group maps can create transient line-shaped hover effects. The ten
        // actual route layers are interactive (Peakbagger documents hover and
        // click behavior); effects are not. Requiring native handlers keeps us
        // from flattening the highlight style while still leaving those
        // handlers completely owned by Peakbagger.
        if (mapType === 'G') {
            const events = layer._events;
            if (!events || !events.mouseover || (!events.click && !layer._popup)) return false;
        }
        return true;
    };

    // A white (configurable) underlay traced along the native track, sitting
    // beneath it so the colored line reads as a cased route — the same effect
    // the embedded ascent map builds with a second polyline.
    const ensureCasing = (layer: PageOwned) => {
        const L = activeMapWin && activeMapWin.L;
        if (!L || typeof L.Polyline !== 'function') return;
        let casing = casings.get(layer);
        if (casing) {
            try { casing.setStyle({ color: routeStyle.casingColor, weight: routeStyle.casingWidth }); }
            catch (error) { /* The casing may already have been removed. */ }
            return;
        }
        try {
            casing = new L.Polyline(layer.getLatLngs(), {
                color: routeStyle.casingColor,
                weight: routeStyle.casingWidth,
                opacity: 0.92,
                interactive: false,
                lineCap: 'round',
                lineJoin: 'round'
            });
        } catch (error) { return; }
        casingLayers.add(casing);
        casings.set(layer, casing);
        try { activeMap.addLayer(casing); } catch (error) {
            casings.delete(layer);
            return;
        }
        activeCasings.add(casing);
        // Keep every casing beneath the native tracks and markers.
        if (typeof casing.bringToBack === 'function') {
            try { casing.bringToBack(); } catch (error) { /* Pane not ready; render order still favors native tracks. */ }
        }
    };

    const removeCasing = (layer: PageOwned) => {
        const casing = casings.get(layer);
        if (!casing) return;
        casings.delete(layer);
        activeCasings.delete(casing);
        if (activeMap && typeof activeMap.removeLayer === 'function') {
            try { activeMap.removeLayer(casing); } catch (error) { /* Already discarded with its map. */ }
        }
    };

    const applyStyle = (layer: PageOwned) => {
        const L = activeMapWin && activeMapWin.L;
        // Never treat our own casing as a native track to widen or re-case.
        if (!activeMap || !L || casingLayers.has(layer) || !isNativeTrack(layer, L)) return;
        if (!originalTrackStyles.has(layer)) {
            originalTrackStyles.set(layer, {
                ...(typeof layer.options?.color === 'string' ? { color: layer.options.color } : {}),
                ...(Number.isFinite(layer.options?.weight) ? { weight: layer.options.weight } : {})
            });
        }
        try { layer.setStyle(trackStyle()); } catch (error) { return; }
        ensureCasing(layer);
        if (enhancedLayers.has(layer) || typeof layer.on !== 'function') return;
        enhancedLayers.add(layer);
        activeEnhancedLayers.add(layer);

        // Peakbagger temporarily changes route styling during hover. Restore
        // our base style after every native mouseout handler has run.
        const handler = () => queueMicrotask(() => {
            if (layer._map === activeMap) {
                try { layer.setStyle(trackStyle()); } catch (error) { /* The native layer may have been removed. */ }
            }
        });
        mouseoutHandlers.set(layer, handler);
        layer.on('mouseout', handler);
    };

    const applyAllStyles = () => {
        if (!activeMap || typeof activeMap.eachLayer !== 'function') return;
        try { activeMap.eachLayer(applyStyle); } catch (error) { /* A live Leaflet layer collection can change during iteration. */ }
    };

    // The Full Screen page (BigMap.aspx) is a shell whose Leaflet map and tracks
    // live in a same-origin MasterMap.aspx child iframe; other layouts may keep
    // them in this window. Return whichever context actually exposes the map so
    // the casing is built in the frame that owns the tracks — the previous
    // code only checked this window and so never found the Full Screen tracks.
    const MAP_IFRAME_SELECTOR = 'iframe#if, iframe[src*="MasterMap.aspx" i], iframe[src*="mastermap.aspx" i]';
    const frameLifecycle = MapFrameLifecycle.create({ selector: MAP_IFRAME_SELECTOR } as never);
    const findMapIframe = () => frameLifecycle.current();

    const resolveMapContext = () => {
        const candidates: PageOwned[] = [];
        const iframe = findMapIframe();
        try { if (iframe && iframe.contentWindow) candidates.push(iframe.contentWindow); }
        catch (error) { /* A cross-origin frame is not ours to read. */ }
        candidates.push(window);

        for (const win of candidates) {
            let L;
            try { L = win.L; } catch (error) { continue; }
            if (!L || typeof L.Map !== 'function') continue;
            for (const map of [win.mapsPlaceholder, win.map]) {
                if (map && typeof map.eachLayer === 'function' && typeof map.on === 'function'
                    && map instanceof L.Map && !removedMaps.has(map)) return { win, map };
            }
        }
        return null;
    };

    const bindMap = () => {
        const context = resolveMapContext();
        if (!context) return false;
        if (context.map !== activeMap) {
            activeMap = context.map;
            activeMapWin = context.win;
            activeMapFrame = context.win === window ? null : findMapIframe();
            mapResizeObserver?.disconnect();
            if (window.ResizeObserver) {
                mapResizeObserver = new ResizeObserver(positionTerrainToggle);
                const element = nativeMapElement();
                if (element) mapResizeObserver.observe(element);
            }
            const generation = mapGeneration;
            const map = activeMap;
            activeMapHandlers = {
                layeradd: (event: PageOwned) => queueMicrotask(() => {
                    if (activeMap !== map || mapGeneration !== generation) return;
                    applyStyle(event && event.layer);
                    scheduleTerrainToggle();
                }),
                layerremove: (event: PageOwned) => {
                    if (activeMap !== map || mapGeneration !== generation) return;
                    removeCasing(event && event.layer);
                    scheduleTerrainToggle();
                }
            };
            activeMap.on('layeradd', activeMapHandlers.layeradd);
            activeMap.on('layerremove', activeMapHandlers.layerremove);
            watchMapReplacement(activeMapWin);
        }
        applyAllStyles();
        updateTerrainToggle();
        return true;
    };

    // === 3D terrain (Full Screen) ===
    // A floating 3D/2D toggle over the native map, mirroring the ascent GPX
    // analyzer. The route geometry comes from the native Leaflet tracks; the
    // renderer, drape specs, and DEM cache are shared with the ascent page via
    // the extension-owned terrain frame (src/terrain/terrain-map.js + terrain/). Group
    // maps carry each track's native color into 3D so climbers stay
    // distinguishable (single-ascent maps use one preferred color); the shared
    // width and casing apply to both. Markers/peaks are not carried into 3D.
    let terrainEnabled = false;
    let terrainThemePref = 'system';
    let terrainCacheLimitMb = Schema.DEFAULTS.terrainCacheLimitMb;
    let terrainConsentPending = false;
    let terrainMount: PageOwned = null;
    let terrainToggle: PageOwned = null;
    let terrainCompass: PageOwned = null;
    let terrainFailureNotice: PageOwned = null;
    let terrainCoordinator: PageOwned = null;
    const TERRAIN_TOGGLE_GAP = 8;
    // Warm the DEM cache when the user signals intent to open 3D by hovering or
    // focusing the toggle. Throttled so a mouse lingering over the button posts
    // at most one hint per window; the worker enforces its own rate limit too.
    const TERRAIN_PREFETCH_THROTTLE_MS = 15 * 1000;
    let terrainPrefetchAt = 0;

    // Reserve the same control column in both renderers. The native measurement
    // only raises the shared CSS anchor for unusually tall native attribution.
    const measureNative2dZoomTop = () => {
        try {
            const doc = activeMapWin && activeMapWin.document;
            const zoom = doc && doc.querySelector('.leaflet-control-zoom');
            const zoomRect = zoom && zoom.getBoundingClientRect();
            if (!zoomRect || !(zoomRect.height > 0)) return null;
            let top = zoomRect.top;
            if (activeMapWin !== window) {
                const iframe = findMapIframe();
                if (iframe) top += iframe.getBoundingClientRect().top;
            }
            return (terrainMount?.getBoundingClientRect().bottom || window.innerHeight) - top;
        } catch (error) {
            return null;
        }
    };
    const positionTerrainToggle = () => {
        if (!terrainToggle) return;
        // Cover only the map, leaving Peakbagger's native subject link and
        // legend visible. The map can move when a narrow header wraps.
        const rect = nativeMapElement()?.getBoundingClientRect();
        if (rect?.width > 0 && rect.height > 0) {
            terrainMount.style.inset = `${rect.top}px auto auto ${rect.left}px`;
            terrainMount.style.width = `${rect.width}px`;
            terrainMount.style.height = `${rect.height}px`;
        }
        const bottom = measureNative2dZoomTop();
        terrainToggle.style.bottom = bottom != null && bottom > 0
            ? `max(var(--bpb-terrain-toggle-bottom), ${Math.round(bottom + TERRAIN_TOGGLE_GAP)}px)` : '';
        if (terrainCompass) terrainCompass.position();
        if (terrainFailureNotice) terrainFailureNotice.position();
    };

    const effectiveTheme = () => ThemeResolve.resolve(terrainThemePref);

    const postTerrain = (type: PageOwned, detail = {}) => window.postMessage({
        __bpbTerrain: true, dir: 'toCS', type, ...detail
    }, location.origin);

    // The element that shows the native 2D map: the same-origin MasterMap child
    // iframe when the map lives there, else the top-window map container.
    const nativeMapElement = () =>
        (activeMapWin && activeMapWin !== window && activeMapFrame)
        || document.getElementById('map')
        || findMapIframe();

    const restoreNativeMap = () => {
        const element = nativeMapElement();
        if (!element) return;
        element.style.visibility = 'visible';
        element.removeAttribute('aria-hidden');
    };

    // Native GPS tracks (single-ascent: one; group: up to ten) flattened into
    // [[lat, lon], …] segments, reduced to the shared point/segment budget. On
    // group maps each segment carries its track's native color, validated
    // ascent link, and the index of the native layer it was cut from (all
    // parallel to segments) so 3D can keep climbers distinct, clickable, and
    // hoverable as whole tracks. Single-ascent maps recolor to the preferred
    // color and have no second track to tell apart.
    const collectRoute = () => {
        const emptyRoute = () => ({ segments: [], colors: [], links: [], tracks: [] });
        if (!activeMap || !activeMapWin || typeof activeMap.eachLayer !== 'function') return emptyRoute();
        const L = activeMapWin.L;
        if (!L) return emptyRoute();
        const segments: [number, number][][] = [];
        const colors: PageOwned = [];
        const links: PageOwned = [];
        const tracks: PageOwned = [];
        const pushLatLngs = (latLngs: PageOwned, color: PageOwned, link: PageOwned, track: PageOwned) => {
            if (!Array.isArray(latLngs) || !latLngs.length) return;
            if (latLngs.every(point => point && Number.isFinite(point.lat) && Number.isFinite(point.lng))) {
                if (latLngs.length >= 2) {
                    segments.push(latLngs.map(point => [point.lat, point.lng]));
                    colors.push(color);
                    links.push(link);
                    tracks.push(track);
                }
                return;
            }
            latLngs.forEach(part => pushLatLngs(part, color, link, track));
        };
        let trackIndex = 0;
        try {
            activeMap.eachLayer((layer: PageOwned) => {
                if (casingLayers.has(layer) || !isNativeTrack(layer, L)) return;
                const group = mapType === 'G';
                const color = group ? nativeTrackColor(layer) : null;
                const link = group ? nativeAscentLink(layer) : null;
                // Native hover highlights one climber's whole track, so every
                // segment cut from the same layer shares that layer's index.
                const track = group ? trackIndex++ : null;
                try { pushLatLngs(layer.getLatLngs(), color, link, track); } catch (error) { /* layer may be mid-removal */ }
            });
        } catch (error) { /* a live Leaflet layer collection can change during iteration */ }
        const limited = gpxMetrics.limitMapRouteSegments(segments);
        // The reducer keeps segment order 1:1, or returns [] when it drops the
        // whole overlay; only then do the parallel metadata arrays fall out of
        // alignment and must be discarded together.
        return limited.length === segments.length
            ? { segments: limited, colors, links, tracks }
            : { segments: limited, colors: [], links: [], tracks: [] };
    };

    // Layer events only need to enable or disable the idle toggle. Avoid
    // flattening, copying, coloring, and reducing every route until the user
    // actually asks to enter 3D.
    const hasNativeRoute = () => {
        if (!activeMap || !activeMapWin || typeof activeMap.eachLayer !== 'function') return false;
        const L = activeMapWin.L;
        if (!L) return false;
        let found = false;
        try {
            activeMap.eachLayer((layer: PageOwned) => {
                if (!found && !casingLayers.has(layer) && isNativeTrack(layer, L)) found = true;
            });
        } catch (error) { /* A live Leaflet layer collection can change during iteration. */ }
        return found;
    };

    // Confirm the URL/header identity against the actual MainPeak Leaflet
    // marker. Nearby peak markers have popups and different icon names; only
    // the subject marker at the exact requested coordinates is accepted.
    const collectPeakFocus = () => {
        if (!peakIdentity || !activeMap || !activeMapWin || typeof activeMap.eachLayer !== 'function') return null;
        const L = activeMapWin.L;
        if (!L || typeof L.Marker !== 'function') return null;
        let state: PageOwned = null;
        try {
            activeMap.eachLayer((layer: PageOwned) => {
                if (state || !(layer instanceof L.Marker) || typeof layer.getLatLng !== 'function') return;
                const point = layer.getLatLng();
                if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)
                    || Math.abs(point.lat - peakIdentity.lat) > 1e-6
                    || Math.abs(point.lng - peakIdentity.lon) > 1e-6) return;
                const iconUrl = layer.options?.icon?.options?.iconUrl;
                if (typeof iconUrl !== 'string' || !/mainpeak[^/]*circle\.gif(?:$|[?#])/i.test(iconUrl)) return;
                state = /mainpeakgreencircle\.gif(?:$|[?#])/i.test(iconUrl)
                    ? 'climbed'
                    : /mainpeakpinkcircle\.gif(?:$|[?#])/i.test(iconUrl) ? 'unclimbed' : 'unknown';
            });
        } catch (error) { return null; }
        return state ? { ...peakIdentity, state } : null;
    };

    const hasTerrainSubject = () => mapType === 'P' ? Boolean(collectPeakFocus()) : hasNativeRoute();

    // Hovering or focusing the idle 3D toggle is explicit intent to open 3D, so
    // it stays inside the same consent scope as opening it: warm the DEM cache
    // for the route bounds or summit focus. Never on page load or when 3D is off.
    const maybePrefetchTerrain = () => {
        if (!terrainCoordinator?.isIdle() || !terrainEnabled) return;
        const nowMs = Date.now();
        if (nowMs - terrainPrefetchAt < TERRAIN_PREFETCH_THROTTLE_MS) return;
        if (mapType === 'P') {
            const focusPeak = collectPeakFocus();
            if (!focusPeak) return;
            terrainPrefetchAt = nowMs;
            postTerrain('prefetch', {
                center: [focusPeak.lat, focusPeak.lon],
                zoom: focusPeak.focusZoom,
                viewport: { width: window.innerWidth, height: window.innerHeight }
            });
            return;
        }
        const { segments } = collectRoute();
        if (!segments.length) return;
        let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
        for (const segment of segments) {
            for (const [lat, lon] of segment) {
                if (lat < minLat) minLat = lat;
                if (lat > maxLat) maxLat = lat;
                if (lon < minLon) minLon = lon;
                if (lon > maxLon) maxLon = lon;
            }
        }
        if (![minLat, minLon, maxLat, maxLon].every(Number.isFinite)) return;
        terrainPrefetchAt = nowMs;
        postTerrain('prefetch', {
            bounds: { minLat, minLon, maxLat, maxLon },
            viewport: { width: window.innerWidth, height: window.innerHeight }
        });
    };

    const terrainBasemaps = () => terrainBasemap.fromWindow(activeMapWin, activeMap);

    const unavailableTerrainCopy = mapType === 'P'
        ? {
            title: 'Available once the peak location loads',
            ariaLabel: '3D terrain is available once the peak location loads',
        }
        : {
            title: 'Available once the map has a GPS track',
            ariaLabel: '3D terrain is available once the map has a GPS track',
        };

    const ensureTerrainToggle = () => {
        if (terrainToggle) return;
        // The fixed overlay follows the native map's bounds, preserving the
        // subject header and legend. Clicks pass through outside its controls
        // until the bridge mounts the active terrain frame here.
        terrainMount = document.createElement('div');
        terrainMount.id = 'bpb-map-viewport';
        terrainMount.className = 'bpb-terrain-mount-fullscreen';
        terrainToggle = document.createElement('button');
        terrainToggle.id = 'bpb-terrain-toggle';
        terrainToggle.className = 'bpb-map-3d-toggle';
        terrainToggle.type = 'button';
        terrainToggle.setAttribute('aria-pressed', 'false');
        terrainToggle.addEventListener('pointerenter', maybePrefetchTerrain);
        terrainToggle.addEventListener('focus', maybePrefetchTerrain);
        terrainMount.append(terrainToggle);
        // A Google-Maps-style compass just above the toggle, shown only in 3D.
        terrainCompass = TerrainCompass.create({
            container: terrainMount,
            toggle: terrainToggle,
            onReset: () => postTerrain('resetNorth')
        });
        terrainFailureNotice = TerrainFailure.createNotice({ container: terrainMount, toggle: terrainToggle });
        document.body.append(terrainMount);
        terrainCoordinator = TerrainCoordinator.create({
            toggle: terrainToggle,
            compass: terrainCompass,
            isEnabled: () => terrainEnabled,
            idleUi: () => {
                const hasSubject = hasTerrainSubject();
                return {
                    disabled: !hasSubject,
                    title: hasSubject
                        ? `View this ${mapType === 'P' ? 'peak' : 'route'} on 3D terrain`
                        : unavailableTerrainCopy.title,
                    ariaLabel: hasSubject
                        ? 'Show 3D terrain'
                        : unavailableTerrainCopy.ariaLabel,
                };
            },
            buildInit: buildTerrainInit,
            nativeMap: () => activeMap,
            hideNativeMap: () => {
                const element = nativeMapElement();
                if (!element) return;
                element.style.visibility = 'hidden';
                element.setAttribute('aria-hidden', 'true');
            },
            restoreNativeMap,
            post: postTerrain,
            requestConsent: () => {
                if (terrainConsentPending || !hasTerrainSubject()) return;
                terrainConsentPending = true;
                postTerrain('requestConsent');
            },
            clearFailure: () => terrainFailureNotice.clear(),
            showFailure: reason => terrainFailureNotice.show(reason),
            setFailureTheme: value => terrainFailureNotice.setTheme(value),
            theme: effectiveTheme,
            position: positionTerrainToggle
        });
    };

    let cancelToggleUpdate: (() => void) | null = null;
    const updateTerrainToggle = () => {
        ensureTerrainToggle();
        terrainMount.hidden = false;
        terrainCoordinator.update();
    };

    // A native settle swaps its markers one layer event at a time. One toggle
    // update per frame keeps that from forcing a layer scan and layout per marker.
    const scheduleTerrainToggle = () => {
        if (cancelToggleUpdate) return;
        const generation = mapGeneration;
        const run = () => {
            cancelToggleUpdate = null;
            if (mapGeneration === generation) updateTerrainToggle();
        };
        if (typeof requestAnimationFrame === 'function') {
            const frame = requestAnimationFrame(run);
            cancelToggleUpdate = () => cancelAnimationFrame(frame);
        } else {
            const timer = setTimeout(run, 0);
            cancelToggleUpdate = () => clearTimeout(timer);
        }
    };

    const buildTerrainInit = () => {
        const {
            segments: routeSegments, colors: routeColors, links: routeLinks, tracks: routeTracks
        } = collectRoute();
        const focusPeak = collectPeakFocus();
        if (!routeSegments.length && !focusPeak) return null;
        const { basemap, basemaps, pickerWidth } = terrainBasemaps();
        return {
            ...(focusPeak ? {
                focus: [focusPeak.lat, focusPeak.lon],
                focusZoom: focusPeak.focusZoom,
                focusPeak: {
                    id: focusPeak.id,
                    name: focusPeak.name,
                    lat: focusPeak.lat,
                    lon: focusPeak.lon,
                    state: focusPeak.state
                }
            } : {
                routeSegments,
                routeColors,
                routeLinks,
                routeTracks,
                routeStyle: { ...routeStyle }
            }),
            theme: effectiveTheme(),
            basemap,
            basemaps,
            pickerWidth,
            cacheLimitMb: Schema.terrainCacheLimitMb(terrainCacheLimitMb)
        };
    };

    const peaksResponder = peakMarkers.createTerrainResponder({
        getIframeSrc: () => findMapIframe()?.src || null,
        post: postTerrain,
    });

    // Replies from the extension-owned terrain frame (via the isolated-world
    // bridge). Same protocol as the ascent page.
    window.addEventListener('message', event => {
        if (event.source !== window || event.origin !== location.origin) return;
        const data = event.data;
        if (!data || data.__bpbTerrain !== true || data.dir !== 'toPage') return;
        if (data.type === 'consentResult' && terrainConsentPending) {
            terrainConsentPending = false;
            if (data.enabled === true) terrainCoordinator.start(true);
            return;
        }
        if (data.type === 'peaksRequest' && !terrainCoordinator.isIdle()) {
            peaksResponder.answer(data);
            return;
        }
        terrainCoordinator.handleMessage(data);
    });

    const repositionTerrain = () => terrainCoordinator?.position();
    window.addEventListener('resize', repositionTerrain);
    window.addEventListener('scroll', repositionTerrain, true);

    window.addEventListener('message', event => {
        if (event.source !== window || event.origin !== location.origin) return;
        const data = event.data;
        if (!data || data.__bpbBigMap !== true || data.dir !== 'toPage') return;
        // The bridge's wire shape, re-validated through the shared schema: this
        // message crosses into the page world, so the sender is not trusted.
        routeStyle = Schema.routeStyle({
            color: data.routeColor,
            width: data.routeWidth,
            casingColor: data.casingColor,
            casingWidth: data.casingWidth
        });
        terrainEnabled = data.enable3dMap === true;
        terrainThemePref = data.theme;
        if (Number.isInteger(data.terrainCacheLimitMb)) terrainCacheLimitMb = data.terrainCacheLimitMb;
        applyAllStyles();
        if (!terrainEnabled && terrainCoordinator?.isOpen()) terrainCoordinator.stop();
        // Keep an open 3D view in sync with a live style/theme change.
        if (terrainCoordinator?.isActive()) postTerrain('update', { routeStyle: { ...routeStyle }, theme: effectiveTheme() });
        updateTerrainToggle();
        if (terrainEnabled && terrainConsentPending && terrainCoordinator.isIdle()) {
            terrainConsentPending = false;
            terrainCoordinator.start();
        }
    });

    const releaseActiveMap = () => {
        cancelToggleUpdate?.(); cancelToggleUpdate = null;
        mapResizeObserver?.disconnect();
        mapResizeObserver = null;
        const map = activeMap;
        const handlers = activeMapHandlers;
        mapGeneration++;
        if (map && handlers && typeof map.off === 'function') {
            try {
                map.off('layeradd', handlers.layeradd);
                map.off('layerremove', handlers.layerremove);
            } catch (error) { /* The old map may already have been discarded. */ }
        }
        for (const casing of activeCasings) {
            try { map?.removeLayer?.(casing); } catch (error) { /* The old map may already have been discarded. */ }
        }
        for (const layer of activeEnhancedLayers) {
            const handler = mouseoutHandlers.get(layer);
            if (handler && typeof layer.off === 'function') {
                try { layer.off('mouseout', handler); } catch (error) { /* The old layer may already be gone. */ }
            }
            const original = originalTrackStyles.get(layer);
            if (original && Object.keys(original).length) {
                try { layer.setStyle(original); } catch (error) { /* The old layer may already be gone. */ }
            }
        }
        activeCasings.clear();
        activeEnhancedLayers.clear();
        enhancedLayers = new WeakSet();
        casings = new WeakMap();
        casingLayers = new WeakSet();
        originalTrackStyles = new WeakMap();
        mouseoutHandlers = new WeakMap();
        activeMap = null;
        activeMapWin = null;
        activeMapFrame = null;
        activeMapHandlers = null;
    };

    const stopBinding = () => {
        if (!retryTimer) return;
        clearInterval(retryTimer);
        retryTimer = null;
    };

    // The map iframe loads and initialises Leaflet after this script runs, so
    // the condition is polled rather than awaited. The wait is bounded: a page
    // whose map never resolves — no `mapsPlaceholder`, a renamed page global, a
    // cross-origin frame — is a page this enhancer has already decided to leave
    // native, and polling it forever leaves a timer running at 4 Hz for the life
    // of the tab. src/gpx/map-overlay.js bounds the same wait on the same
    // condition; these two used to disagree, and the unbounded one was wrong.
    //
    // Giving up is not permanent: frame insertion, replacement, and reload each
    // call startBinding() again through the shared lifecycle, and a fresh
    // attempt gets a fresh deadline. The 10-second notice stays separate because
    // "slow" and "gave up" are different facts — a map that binds at 12 seconds
    // still reports that it was slow.
    const BIND_RETRY_MS = 250;
    const BIND_CEILING_MS = 30000;
    const startBinding = () => {
        if (retryTimer || bindMap()) return;
        const startedAt = Date.now();
        let warned = false;
        retryTimer = setInterval(() => {
            if (bindMap()) {
                stopBinding();
                return;
            }
            const elapsedMs = Date.now() - startedAt;
            if (!warned && elapsedMs >= 10000) {
                warned = true;
                console.warn('Better Peakbagger: still waiting for the Full Screen Map');
            }
            if (elapsedMs >= BIND_CEILING_MS) {
                stopBinding();
                console.warn('Better Peakbagger: gave up waiting for the Full Screen Map');
            }
        }, BIND_RETRY_MS);
    };

    // Let go of the removed map at once, then poll until `mapsPlaceholder`
    // names its replacement; the ready event usually rebinds sooner.
    const mapRemoved = (event: Event) => {
        const map = (event as CustomEvent).detail?.map;
        if (!map || typeof map !== 'object') return;
        removedMaps.add(map);
        if (map !== activeMap) return;
        releaseActiveMap();
        scheduleTerrainToggle();
        startBinding();
    };
    const mapReady = (event: Event) => {
        const map = (event as CustomEvent).detail?.map;
        if (!map || map === activeMap || removedMaps.has(map)) return;
        if (bindMap()) stopBinding();
    };
    const unwatchMapReplacement = () => {
        if (!mapEventWin) return;
        try {
            mapEventWin.removeEventListener('bpb-map-removed', mapRemoved);
            mapEventWin.removeEventListener('bpb-map-ready', mapReady);
        } catch (error) { /* The old frame window may already be discarded. */ }
        mapEventWin = null;
    };
    const watchMapReplacement = (win: PageOwned) => {
        if (win === mapEventWin) return;
        unwatchMapReplacement();
        try {
            win.addEventListener('bpb-map-removed', mapRemoved);
            win.addEventListener('bpb-map-ready', mapReady);
            mapEventWin = win;
        } catch (error) { /* A frame that refuses listeners stays on the frame lifecycle. */ }
    };

    const resetFrameState = () => {
        // A reloaded frame keeps its WindowProxy but drops listeners added to
        // the old document's window, so always re-add them on the next bind.
        unwatchMapReplacement();
        stopBinding();
        terrainConsentPending = false;
        terrainPrefetchAt = 0;
        if (terrainCoordinator?.isOpen()) terrainCoordinator.reset();
        releaseActiveMap();
        peaksResponder.reset();
        startBinding();
    };

    window.postMessage({ __bpbBigMap: true, dir: 'toCS', type: 'get' }, location.origin);
    frameLifecycle.subscribe(resetFrameState);
    frameLifecycle.start();
    startBinding();
    PageLifecycle.create({
        onSuspend: () => {
            stopBinding();
            if (terrainCoordinator?.isOpen() && !terrainCoordinator.isActive()) {
                terrainCoordinator.reset();
            }
        },
        onResume: () => {
            frameLifecycle.refresh();
            startBinding();
            terrainCoordinator?.update();
            terrainCoordinator?.position();
            window.postMessage({ __bpbBigMap: true, dir: 'toCS', type: 'get' }, location.origin);
        },
        onDispose: () => {
            window.removeEventListener('resize', repositionTerrain);
            window.removeEventListener('scroll', repositionTerrain, true);
            stopBinding();
            if (terrainCoordinator?.isOpen()) terrainCoordinator.reset();
            unwatchMapReplacement();
            releaseActiveMap();
            frameLifecycle.dispose();
        },
    });
})();
