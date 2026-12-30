// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — isolated-world bridge for the extension-owned terrain
// frame. MapLibre and its worker run in terrain/terrain.html, where they have a
// real extension origin instead of a browser-specific content-script sandbox.

import { readVectorPaint } from '../maps/vector-basemap.ts';
import type { VectorPaint } from '../maps/vector-basemap.ts';
import { settings } from '../settings/settings.ts';
import { EXPERIMENTAL_LAYER_IDS } from '../settings/experimental-features.ts';
import { terrainCamera } from './terrain-camera.ts';
import { readSnotelMapStations, readSnotelMapOcclusions } from '../snow/snotel-map-data.ts';
import { readForecastDrawing, type ForecastDrawing } from '../avalanche/forecast-shapes.ts';
import { readLayerSnapshot, readLayerStatus, readBasemapChoices, readMapCenter, readAttributionInset, readTerrainStats } from '../maps/map-layer-protocol.ts';
import { sentinelTarget } from '../maps/sentinel-core.ts';
import { overlayBounds } from '../maps/map-overlay-providers.ts';
import { terrainFailure } from './terrain-failure.ts';
import { TERRAIN_FRAME_KEEP_ALIVE_MS } from './terrain-lifecycle.ts';
import { readSearchPin, type SearchPinMessage } from './terrain-search-pin.ts';

interface TerrainInitData { [field: string]: unknown; }
type LayerSnapshot = NonNullable<ReturnType<typeof readLayerSnapshot>>;
interface PendingInit { payload?: unknown; conditions?: unknown[]; [field: string]: unknown; }
interface ActivationRequest { token: string; expiresAt: number; }
interface BasicRuntime { sendMessage?(message: unknown): Promise<{ ok?: boolean; token?: string; expiresAt?: number } | undefined>; getURL(path: string): string; }

// Kept as an IIFE for scoping; dependencies are ES imports, no globals published.
(() => {
    'use strict';

    const PAGE_MESSAGE_TAG = '__bpbTerrain';
    const FRAME_MESSAGE_TAG = '__bpbTerrainFrame';
    // A reason crosses a trust boundary here, so it is checked — against the set
    // src/terrain/terrain-failure.js owns, never a local copy of it.
    const ALLOWED_FAILURES = terrainFailure.REASONS;

    let frame: HTMLIFrameElement | null = null;
    let pendingInit: PendingInit | null = null;
    // Capture updates before the worker has even issued the frame capability;
    // pendingInit owns the later iframe handshake and authorization window.
    let pendingLaunch: PendingInit | null = null;
    // Keep-alive: after a 'destroy' the loaded frame stays in the DOM at opacity
    // 0 for a TTL so a quick 2D→3D re-entry resumes MapLibre instead of rebuilding
    // it. frameLoaded gates whether there is anything worth suspending.
    let suspended = false;
    let suspendTimer: ReturnType<typeof setTimeout> | null = null;
    let frameLoaded = false;
    let frameGeneration = 0;
    let launchRevision = 0;
    let awaitingFrameReady = false;
    let latestLayers: LayerSnapshot | null = null;
    // A restored frame asks for its layers at once, before the page has read
    // the experimental switches again. It gets those layers with the next snapshot.
    window.addEventListener('pagehide', event => {
        if (event.persisted && latestLayers) latestLayers = { ...latestLayers, state: { ...latestLayers.state,
            ...Object.fromEntries(EXPERIMENTAL_LAYER_IDS.map(id => [id, { ...latestLayers!.state[id], enabled: false }])) } };
    });
    // Avalanche zones the page last drew in this 3D view, replayed like the layers.
    let latestZones: ForecastDrawing | null = null;
    // The page's coordinate search pin, replayed (without camera focus) to a
    // frame that loads or resumes after the pin changed.
    let latestSearchPin: SearchPinMessage | null = null;
    let pendingDrape: { bitmap: ImageBitmap; paint: VectorPaint } | null = null;
    let terrainEnabled: boolean | null | undefined = false;
    let terrainTheme = 'system';
    let settingsRevision = 0;
    let consentElement: HTMLElement | null = null;
    let consentKeyHandler: ((event: KeyboardEvent) => void) | null = null;
    let consentReturnFocus: HTMLElement | null = null;
    const activationPromises = new Map<string, Promise<ActivationRequest | null>>();

    const runtime = () => ((globalThis as unknown as { browser?: { runtime?: BasicRuntime } }).browser || globalThis.chrome as unknown as { runtime?: BasicRuntime } | undefined)?.runtime || null;

    const issueActivation = (action: string) => {
        const api = runtime();
        if (!api || typeof api.sendMessage !== 'function') return Promise.resolve(null);
        const request = Promise.resolve(api.sendMessage({
            type: 'TERRAIN_ACTIVATION_ISSUE',
            action,
        })).then(reply => reply?.ok === true && typeof reply.token === 'string'
            && Number.isFinite(reply.expiresAt)
            ? { token: reply.token, expiresAt: reply.expiresAt! }
            : null, () => null);
        activationPromises.set(action, request);
        return request;
    };

    const activationFor = async (action: string, consume = true) => {
        const pending = activationPromises.get(action);
        if (!pending) return null;
        if (consume) activationPromises.delete(action);
        const activation = await pending;
        if (!activation || activation.expiresAt <= Date.now()) return null;
        return activation.token;
    };

    const terrainControl = (event: Event) => {
        const path = (typeof event.composedPath === 'function' ? event.composedPath() : [event.target]) as (Element | null)[];
        return path.find(node => node?.id === 'bpb-terrain-toggle'
            || node?.classList?.contains('bpb-terrain-consent-primary')) || null;
    };

    // Includes a launch still loading. The toggle itself always mints: a re-open can
    // land before this bridge has seen the cancel, so it cannot tell the two apart.
    const viewOpen = () => Boolean(pendingLaunch || frame && !suspended);

    // The analyzer's segment-view switch rebuilds the route, restarting an open
    // 3D view. That restart comes from this trusted click.
    const viewSwitchControl = (event: Event) => (event.composedPath() as (Element | null)[])
        .some(node => node?.classList?.contains('bpb-gpx-segment-view'));

    // Page-world coordinators own map data, but only the isolated extension
    // world can mint the opaque capability that lets data start provider work.
    // The page can call click() or forge bridge messages; neither produces a
    // trusted event here.
    window.addEventListener('click', event => {
        if (!event.isTrusted) return;
        if (terrainControl(event) || viewOpen() && viewSwitchControl(event)) void issueActivation('init');
    }, true);
    window.addEventListener('keydown', event => {
        if (!event.isTrusted || !terrainControl(event)
            || (event.key !== 'Enter' && event.key !== ' ')
            || event.ctrlKey || event.metaKey || event.altKey) return;
        void issueActivation('init');
    }, true);
    window.addEventListener('pointerover', event => {
        if (event.isTrusted && terrainControl(event)) void issueActivation('prefetch');
    }, true);
    window.addEventListener('focus', event => {
        if (event.isTrusted && terrainControl(event)) void issueActivation('prefetch');
    }, true);

    const postToPage = (type: string, detail: Record<string, unknown> = {}) => window.postMessage({
        [PAGE_MESSAGE_TAG]: true,
        dir: 'toPage',
        type,
        ...detail
    }, location.origin);

    const clearSuspendTimer = () => {
        if (suspendTimer !== null) {
            clearTimeout(suspendTimer);
            suspendTimer = null;
        }
    };

    const removeFrame = () => {
        clearSuspendTimer();
        controlResizeObserver?.disconnect();
        controlResizeObserver = null;
        pendingLaunch = null;
        suspended = false;
        frameLoaded = false;
        awaitingFrameReady = false;
        if (!frame) return;
        frame.remove();
        frame = null;
        pendingInit = null;
    };

    // The frame's own origin, resolved from the packaged URL this bridge is
    // about to load into it. The init/resume payloads carry the ascent's route
    // coordinates, so this is the one message in the extension that must not be
    // broadcast: '*' would hand the track to whatever document happened to
    // occupy the frame. The frame pins its reply origin the same way.
    const frameOrigin = () => {
        try {
            const parsed = new URL(globalThis.chrome.runtime.getURL('terrain/terrain.html'));
            // Node and ordinary web pages follow the generic URL standard and
            // can report opaque origins for browser-extension schemes. Browsers
            // give extension documents their scheme+host origin; spell out that equivalent so
            // the same exact-origin contract is testable outside a browser.
            if (parsed.origin !== 'null') return parsed.origin;
            return parsed.protocol.endsWith('-extension:') && parsed.host
                ? `${parsed.protocol}//${parsed.host}`
                : null;
        }
        catch { return null; }
    };

    const postToFrame = (type: string, detail: Record<string, unknown> = {}, transfer: Transferable[] = []) => {
        const target = frameOrigin();
        if (!frame || !frame.contentWindow || !target) return;
        try {
            frame.contentWindow.postMessage({
                [FRAME_MESSAGE_TAG]: true,
                dir: 'toFrame',
                type,
                generation: frameGeneration,
                ...detail
            }, target, transfer);
        } catch (error) {
            // A frame that will not accept the message is a frame there is
            // nothing more to say to. Never let a failed notification abort the
            // caller — 'destroy' is followed by the teardown that actually
            // removes the iframe, and that must happen either way.
            console.warn('Better Peakbagger: 3D terrain frame message failed', error);
        }
    };

    // Read DOM geometry in the isolated bridge for every owning surface. The
    // native map stays laid out while hidden, so credits wrapping and viewport
    // resizing cannot give the two renderers different zoom-control anchors.
    let controlResizeObserver: ResizeObserver | null = null;
    const nativeZoomControl = () => {
        try {
            const native = document.querySelector<HTMLIFrameElement>('iframe[src*="MasterMap.aspx" i]');
            const doc = native?.contentDocument || document;
            const zoom = doc.querySelector('.leaflet-control-zoom')?.getBoundingClientRect();
            const map = native ? { width: native.contentWindow!.innerWidth, height: native.contentWindow!.innerHeight,
                right: native.contentWindow!.innerWidth, bottom: native.contentWindow!.innerHeight }
                : document.getElementById('map')?.getBoundingClientRect();
            if (!zoom?.width || !zoom.height || !map?.width || !map.height) return null;
            return { right: map.right - zoom.right, bottom: map.bottom - zoom.bottom, width: zoom.width, height: zoom.height };
        } catch { return null; }
    };

    const fail = (reason: string) => {
        launchRevision++;
        discardDrape();
        removeFrame();
        postToPage('error', { reason: ALLOWED_FAILURES.has(reason) ? reason : 'renderer' });
    };

    // Relay a page prefetch hint to the background worker as a bounded, sanity-
    // checked TERRAIN_PREFETCH. Only fires while the feature is on; the worker
    // still re-validates the sender, the feature gate, and the numbers. The
    // reply is ignored — a warm cache is a best-effort optimization.
    const forwardPrefetch = async (data: TerrainInitData & { viewport?: { width: number; height: number }; bounds?: { minLat: number; minLon: number; maxLat: number; maxLon: number }; center?: [number, number]; zoom?: number }) => {
        const activation = await activationFor('prefetch');
        if (!activation) return;
        // A hover can arrive in the same task that booted this bridge. Wait for
        // the initial feature gate instead of treating its temporary false
        // default as a durable opt-out and dropping the one warm-up hint.
        await settingsReady;
        if (!terrainEnabled) return;
        const api = runtime();
        if (!api || typeof api.sendMessage !== 'function') return;
        const viewport = data && data.viewport;
        if (!viewport || !Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)) return;
        const payload: Record<string, unknown> = {
            type: 'TERRAIN_PREFETCH',
            activation,
            viewport: { width: viewport.width, height: viewport.height }
        };
        const bounds = data.bounds;
        if (bounds && typeof bounds === 'object'
            && [bounds.minLat, bounds.minLon, bounds.maxLat, bounds.maxLon].every(Number.isFinite)) {
            payload.bounds = {
                minLat: bounds.minLat, minLon: bounds.minLon,
                maxLat: bounds.maxLat, maxLon: bounds.maxLon
            };
        } else if (Array.isArray(data.center) && data.center.length === 2
            && data.center.every(Number.isFinite) && Number.isFinite(data.zoom)) {
            payload.center = [data.center[0], data.center[1]];
            payload.zoom = data.zoom;
        } else {
            return;
        }
        try {
            const reply = api.sendMessage(payload);
            if (reply && typeof reply.then === 'function') reply.catch(() => {});
        } catch (error) {
            // A torn-down worker channel is a normal transient; nothing to warm.
        }
    };

    // Named `next`, not `settings`: the module-level import is the settings
    // store, and shadowing it here made `settings.set(...)` inside this file
    // read as though it might mean the snapshot rather than the store.
    const applySettings = (next: { enable3dMap?: unknown; theme?: unknown; [field: string]: unknown } | null | undefined) => {
        terrainEnabled = next && next.enable3dMap === true;
        terrainTheme = next && typeof next.theme === 'string' ? next.theme : 'system';
        if (!terrainEnabled) launchRevision++;
        if (!terrainEnabled && frame) fail('unavailable');
    };

    const dismissConsent = () => {
        if (!consentElement) return;
        document.removeEventListener('keydown', consentKeyHandler!, true);
        consentElement.remove();
        consentElement = null;
        consentKeyHandler = null;
        const returnFocus = consentReturnFocus;
        consentReturnFocus = null;
        if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === 'function') returnFocus.focus();
    };

    const finishConsent = (enabled: boolean) => {
        dismissConsent();
        postToPage('consentResult', { enabled: enabled === true });
    };

    const createTextElement = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string) => {
        const element = document.createElement(tag);
        if (className) element.className = className;
        element.textContent = text;
        return element;
    };

    const showConsent = () => {
        if (consentElement) {
            consentElement.querySelector<HTMLElement>('.bpb-terrain-consent-primary')?.focus();
            return;
        }

        const backdrop = document.createElement('div');
        backdrop.id = 'bpb-terrain-consent';
        backdrop.className = 'bpb-terrain-consent-backdrop';
        backdrop.dataset.theme = settings.resolveTheme(terrainTheme);

        const dialog = document.createElement('section');
        dialog.className = 'bpb-terrain-consent-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'bpb-terrain-consent-title');
        dialog.setAttribute('aria-describedby', 'bpb-terrain-consent-summary bpb-terrain-consent-later');

        const title = createTextElement('h2', '', 'Turn on 3D maps?');
        title.id = 'bpb-terrain-consent-title';
        const summary = createTextElement('p', '',
            'Better Peakbagger will request map tiles for the area you view. Tile coordinates and standard request metadata are sent to these third-party services:');
        summary.id = 'bpb-terrain-consent-summary';

        const providerList = document.createElement('ul');
        providerList.className = 'bpb-terrain-consent-providers';
        const addProvider = (name: string, detail: string, href: string) => {
            const item = document.createElement('li');
            const copy = document.createElement('span');
            const providerName = createTextElement('strong', '', name);
            const providerDetail = createTextElement('span', '', detail);
            copy.append(providerName, providerDetail);
            const link = createTextElement('a', '', 'Privacy notice');
            link.href = href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.setAttribute('aria-label', `${name} privacy notice`);
            item.append(copy, link);
            providerList.append(item);
        };
        addProvider('Mapterhorn', 'Elevation tiles', 'https://mapterhorn.com/privacy-policy/');
        addProvider('Maptoolkit', 'Hiking map tiles, labels and icons, when selected', 'https://www.maptoolkit.org/privacy');
        addProvider('Microsoft Planetary Computer', 'Sentinel-2 imagery and capture search, when selected', 'https://privacy.microsoft.com/privacystatement');

        const selectedProvider = createTextElement('p', 'bpb-terrain-consent-detail',
            'Your selected 2D map layer may also be requested from the provider named in the layer menu.');
        const later = createTextElement('p', 'bpb-terrain-consent-later',
            'Choose Not now to keep 3D maps off. You can enable them later in Better Peakbagger Settings.');
        later.id = 'bpb-terrain-consent-later';
        const error = createTextElement('p', 'bpb-terrain-consent-error', '');
        error.setAttribute('role', 'status');
        error.setAttribute('aria-live', 'polite');

        const actions = document.createElement('div');
        actions.className = 'bpb-terrain-consent-actions';
        const cancel = createTextElement('button', 'bpb-terrain-consent-secondary', 'Not now');
        cancel.type = 'button';
        const enable = createTextElement('button', 'bpb-terrain-consent-primary', 'Enable and open 3D');
        const enableLabel = createTextElement('span', '', enable.textContent);
        enable.replaceChildren(enableLabel);
        enable.type = 'button';
        actions.append(cancel, enable);

        dialog.append(title, summary, providerList, selectedProvider, later, actions, error);
        backdrop.append(dialog);
        consentElement = backdrop;
        consentReturnFocus = document.getElementById('bpb-terrain-toggle');

        const cancelConsent = () => finishConsent(false);
        cancel.addEventListener('click', cancelConsent);
        enable.addEventListener('click', async event => {
            // Isolated-world handlers are private, but their DOM nodes are
            // shared with the host page. Require real user activation so page
            // script cannot call button.click() to flip an extension feature
            // gate without consent.
            if (!event.isTrusted) return;
            enable.disabled = true;
            cancel.disabled = true;
            enableLabel.textContent = 'Enabling…';
            error.textContent = '';
            try {
                const next = await settings.set({ enable3dMap: true });
                if (!next || next.enable3dMap !== true) throw new Error('Setting was not saved');
                applySettings(next);
                finishConsent(true);
            } catch (exception) {
                enable.disabled = false;
                cancel.disabled = false;
                enableLabel.textContent = 'Try again';
                error.textContent = '3D maps could not be enabled. Try again or use Better Peakbagger Settings.';
                enable.focus();
            }
        });

        consentKeyHandler = (event: KeyboardEvent) => {
            if (!consentElement) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                cancelConsent();
                return;
            }
            if (event.key !== 'Tab') return;
            const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)'));
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', consentKeyHandler, true);
        document.body.append(backdrop);
        enable.focus();
    };

    const initialSettingsRevision = settingsRevision;
    const settingsReady = settings.get().then(initial => {
        // A storage push can beat the initial async read. Never let that
        // stale read override the newer feature-gate value.
        if (settingsRevision === initialSettingsRevision) applySettings(initial);
    }, () => {
        if (settingsRevision === initialSettingsRevision) terrainEnabled = false;
    });

    settings.subscribe((changed: Record<string, unknown>) => {
        settingsRevision++;
        applySettings(changed);
    });

    const buildInitPayload = (data: TerrainInitData) => ({
        routeSegments: data.routeSegments,
        routeColors: data.routeColors,
        routeLinks: data.routeLinks,
        routeTracks: data.routeTracks,
        camera: terrainCamera.clean(data.camera),
        focus: data.focus,
        focusZoom: data.focusZoom,
        focusPeak: data.focusPeak,
        snowStations: readSnotelMapStations(data.snowStations) || [],
        conditions: [],
        occlusions: readSnotelMapOcclusions(data.occlusions),
        routeStyle: data.routeStyle,
        theme: data.theme,
        basemap: data.basemap,
        basemaps: data.basemaps,
        pickerWidth: data.pickerWidth,
        cacheLimitMb: data.cacheLimitMb,
        zoomControl: nativeZoomControl()
    });

    const createFrame = async (data: TerrainInitData) => {
        const revision = ++launchRevision;
        const payload = buildInitPayload(data);
        latestZones = null; // The page draws its current ones once 3D is up.
        pendingLaunch = payload;
        const requested = activationPromises.has('init');
        const activation = await activationFor('init');
        if (!activation || revision !== launchRevision) {
            if (pendingLaunch === payload) pendingLaunch = null;
            // A forged init stays silent. A real click whose capability lapsed
            // reports at once rather than leaving the page spinning to its deadline.
            if (requested && revision === launchRevision) postToPage('error', { reason: 'timeout' });
            return;
        }
        await settingsReady;
        if (revision !== launchRevision) { if (pendingLaunch === payload) pendingLaunch = null; return; }
        pendingLaunch = null;
        if (!terrainEnabled) {
            fail('unavailable');
            return;
        }
        // Resume the suspended frame with the fresh route/camera/theme instead of
        // building a new iframe + MapLibre + CSP worker. The frame re-applies the
        // payload to its live map and replies with a normal 'loaded'.
        if (suspended && frame && frame.contentWindow) {
            clearSuspendTimer();
            suspended = false;
            frameLoaded = false;
            awaitingFrameReady = false;
            frameGeneration = frameGeneration >= Number.MAX_SAFE_INTEGER ? 1 : frameGeneration + 1;
            pendingInit = payload;
            postToFrame('resume', { ...payload, activation });
            flushDrape();
            return;
        }
        if (frame) return;
        // The MAIN-world coordinator (ascent GPX analyzer, Full Screen BigMap,
        // or a Peak page) owns the map viewport element and only sends 'init'
        // once it has a validated route or summit focus to draw, so the bridge
        // just needs the shared mount to exist.
        const viewport = document.getElementById('bpb-map-viewport');
        if (!viewport || !globalThis.chrome?.runtime?.getURL) {
            fail('unavailable');
            return;
        }

        const terrainFrame = document.createElement('iframe');
        terrainFrame.id = 'bpb-terrain-frame';
        terrainFrame.title = 'Interactive 3D terrain map';
        terrainFrame.setAttribute('aria-label', 'Interactive 3D terrain map');
        terrainFrame.addEventListener('error', () => {
            if (frame === terrainFrame) fail('frame');
        }, { once: true });
        pendingInit = { ...payload, activation };
        frameLoaded = false;
        awaitingFrameReady = true;
        frameGeneration = frameGeneration >= Number.MAX_SAFE_INTEGER ? 1 : frameGeneration + 1;
        terrainFrame.src = chrome.runtime.getURL('terrain/terrain.html');
        frame = terrainFrame;
        viewport.append(terrainFrame);
        if (window.ResizeObserver) {
            controlResizeObserver = new ResizeObserver(() => {
                if (frameLoaded && !suspended) postToFrame('zoomControl', { zoomControl: nativeZoomControl() });
            });
            controlResizeObserver.observe(viewport);
            try {
                const credits = document.querySelector<HTMLIFrameElement>('iframe[src*="MasterMap.aspx" i]')?.contentDocument
                    ?.querySelector('.leaflet-control-attribution');
                if (credits) controlResizeObserver.observe(credits);
            } catch { /* A cross-origin native map cannot supply geometry. */ }
        }
    };

    // The 2D paint on screen when 3D opened, held until the frame can take it.
    // A page-owned bitmap is inert pixels; only its shape needs validating.
    const discardDrape = () => { pendingDrape?.bitmap.close(); pendingDrape = null; };
    const flushDrape = () => {
        if (!pendingDrape || !frame || awaitingFrameReady || pendingLaunch || suspended) return;
        const { bitmap, paint } = pendingDrape;
        pendingDrape = null;
        postToFrame('drape', { bitmap, ...paint }, [bitmap]);
    };
    const receiveDrape = (data: { bitmap?: unknown }) => {
        const { bitmap } = data;
        if (typeof ImageBitmap !== 'function' || !(bitmap instanceof ImageBitmap)) return;
        const paint = readVectorPaint(data);
        if (!paint || !(pendingLaunch || pendingInit)) { bitmap.close(); return; }
        discardDrape();
        pendingDrape = { bitmap, paint };
        flushDrape();
    };

    window.addEventListener('message', event => {
        const data = event.data;

        if (data?.[PAGE_MESSAGE_TAG] === true && data.dir === 'toCS' && data.type === 'drape' && event.origin === location.origin
            && (event.source === window || event.source === document.querySelector<HTMLIFrameElement>('iframe[src*="MasterMap.aspx" i]')?.contentWindow)) {
            receiveDrape(data);
            return;
        }
        if (event.source === window && event.origin === location.origin
            && data && data[PAGE_MESSAGE_TAG] === true && data.dir === 'toCS') {
            if (data.type === 'requestConsent') {
                void (async () => {
                    // A forged request has no activation and gets no answer. A
                    // real one that lapsed must release the page's pending click.
                    const requested = activationPromises.has('init');
                    if (!await activationFor('init', false)) {
                        if (requested) postToPage('consentResult', { enabled: false });
                        return;
                    }
                    await settingsReady;
                    if (terrainEnabled) postToPage('consentResult', { enabled: true });
                    else showConsent();
                })();
            } else if (data.type === 'init') createFrame(data);
            else if (data.type === 'destroy') {
                launchRevision++;
                pendingLaunch = null;
                discardDrape();
                if (suspended) {
                    // Already parked at opacity 0; nothing more to do.
                } else if (frame && frameLoaded) {
                    // Park the loaded frame instead of tearing it down.
                    postToFrame('suspend');
                    frame.style.opacity = '0';
                    frame.style.pointerEvents = 'none';
                    suspended = true;
                    clearSuspendTimer();
                    suspendTimer = setTimeout(() => {
                        postToFrame('destroy');
                        removeFrame();
                    }, TERRAIN_FRAME_KEEP_ALIVE_MS);
                } else {
                    // A destroy that raced the boot (frame not yet loaded): the
                    // old hard teardown.
                    postToFrame('destroy');
                    removeFrame();
                }
                postToPage('destroyed');
            } else if (data.type === 'highlight') {
                postToFrame('highlight', { coordinates: data.coordinates, series: data.series });
            } else if (data.type === 'searchPin') {
                const message = readSearchPin(data);
                if (!message) return;
                // A page script can post here too. Placing a pin, moving the
                // camera and opening the location menu need the user's own
                // activation; removing one never does.
                const active = navigator.userActivation?.isActive === true;
                if (message.coordinates && !active) return;
                const focus = message.focus && active;
                latestSearchPin = { ...message, focus: false };
                if (frameLoaded && !suspended) postToFrame('searchPin', { ...message, focus });
            } else if (data.type === 'stats') {
                // Opt-in camera numbers for Stats for nerds. The page asks again after each launch.
                if (frameLoaded && !suspended) postToFrame('stats', { enabled: data.enabled === true });
            } else if (data.type === 'resetNorth') {
                postToFrame('resetNorth');
            } else if (data.type === 'prefetch') {
                // Ask the background worker to warm the origin-keyed DEM cache
                // for a view the user signalled intent to open (toggle hover).
                // Gated on the same feature flag as the frame; the worker
                // re-checks the setting and the sender before any tile fetch.
                void forwardPrefetch(data);
            } else if (data.type === 'cameraRequest') {
                if (Number.isSafeInteger(data.requestId) && data.requestId > 0) {
                    postToFrame('cameraRequest', { requestId: data.requestId });
                }
            } else if (data.type === 'peaks') {
                postToFrame('peaks', { requestId: data.requestId, peaks: data.peaks, unavailable: data.unavailable,
                    rateLimited: data.rateLimited === true,
                    retryAt: Number.isFinite(data.retryAt) && data.retryAt > Date.now() && data.retryAt <= Date.now() + 86400_000 ? data.retryAt : null });
            } else if (data.type === 'layers') {
                const snapshot = readLayerSnapshot(data.snapshot);
                if (!snapshot || latestLayers && snapshot.revision < latestLayers.revision) return;
                latestLayers = snapshot;
                if (frameLoaded && !suspended) postToFrame('layers', { snapshot });
            } else if (data.type === 'avalanche') {
                const drawing = readForecastDrawing(data);
                if (!drawing) return;
                latestZones = { ...latestZones, ...drawing };
                if (frameLoaded && !suspended) postToFrame('avalanche', { ...drawing });
            } else if (data.type === 'customTask') {
                if (!frameLoaded || suspended || !['resolve', 'test', 'cancel'].includes(data.action)
                    || typeof data.requestId !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(data.requestId)
                    || typeof data.mapId !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(data.mapId)) return;
                postToFrame('customTask', { requestId: data.requestId, mapId: data.mapId, action: data.action,
                    id: typeof data.id === 'string' ? data.id.slice(0, 80) : '', sourceRevision: Number.isSafeInteger(data.sourceRevision) ? data.sourceRevision : 0 });
            } else if (data.type === 'layerAction') {
                if (!frameLoaded || suspended) return;
                if (data.action === 'basemap' && typeof data.selection === 'string' && /^(?:terrain|maptoolkit|\d{1,3})$/.test(data.selection)) {
                    postToFrame('layerAction', { action: 'basemap', selection: data.selection });
                } else if (data.id === 'wildfire' && data.action === 'retry') {
                    postToFrame('layerAction', { id: 'wildfire', action: 'retry' });
                } else if (['land', 'strava'].includes(data.id) && data.action === 'granted') {
                    postToFrame('layerAction', { id: data.id, action: 'granted' });
                } else if (['sentinel', 'snow', 'slope', 'land', 'cell', 'strava'].includes(data.id) && ['retry', 'capture'].includes(data.action)) {
                    postToFrame('layerAction', { id: data.id, action: data.action, capture: typeof data.capture === 'string' ? data.capture.slice(0, 120) : '' });
                }
            } else if (data.type === 'snowStations') {
                const snowStations = readSnotelMapStations(data.snowStations);
                if (!snowStations) return;
                const reveal = data.reveal === true && !suspended;
                const conditions = Array.isArray(data.conditions) ? data.conditions.filter((id: string) => snowStations.some(station => station.id === id)) : undefined;
                const pending = pendingLaunch || pendingInit;
                if (pending) {
                    pending.snowStations = snowStations; pending.revealSnowStations = reveal;
                    pending.occlusions = readSnotelMapOcclusions(data.occlusions);
                    pending.conditions = (conditions || pending.conditions as string[]).filter((id: string) => snowStations.some(station => station.id === id));
                }
                postToFrame('snowStations', { snowStations, reveal, conditions, occlusions: readSnotelMapOcclusions(data.occlusions) });
            } else if (data.type === 'update') {
                const pending = pendingLaunch || pendingInit;
                if (pending) {
                    if (data.routeStyle !== undefined) pending.routeStyle = data.routeStyle;
                    if (data.theme !== undefined) pending.theme = data.theme;
                    pending.updatePending = true;
                }
                postToFrame('update', { routeStyle: data.routeStyle, theme: data.theme });
            }
            return;
        }

        const expectedFrameOrigin = frameOrigin();
        if (!frame || event.source !== frame.contentWindow || !expectedFrameOrigin
            || event.origin !== expectedFrameOrigin
            || !data || data[FRAME_MESSAGE_TAG] !== true || data.dir !== 'toParent') return;

        if (data.type === 'ready') {
            if (awaitingFrameReady && pendingInit) {
                awaitingFrameReady = false;
                frameLoaded = false;
                postToFrame('init', pendingInit);
                flushDrape();
            }
        } else if (data.generation !== frameGeneration) {
            return;
        } else if (data.type === 'loaded') {
            postToFrame('zoomControl', { zoomControl: nativeZoomControl() });
            // An overlay can change after init was posted but before the
            // frame's asynchronous authorization completed. Replay the latest
            // snapshot once it can accept updates, including a toggle-off.
            if (pendingInit) {
                if (pendingInit.updatePending) postToFrame('update', { routeStyle: pendingInit.routeStyle, theme: pendingInit.theme });
                postToFrame('snowStations', { snowStations: pendingInit.snowStations, reveal: pendingInit.revealSnowStations === true, conditions: pendingInit.conditions, occlusions: pendingInit.occlusions });
            }
            pendingInit = null;
            frameLoaded = true;
            if (latestLayers) postToFrame('layers', { snapshot: latestLayers });
            if (latestZones) postToFrame('avalanche', { ...latestZones });
            if (latestSearchPin) postToFrame('searchPin', { ...latestSearchPin });
            frame.style.opacity = '1';
            frame.style.pointerEvents = 'auto';
            postToPage('loaded', { navTop: data.navTop, camera: terrainCamera.clean(data.camera) });
        } else if (data.type === 'layerResume') {
            if (!suspended && frameLoaded && latestLayers) postToFrame('layers', { snapshot: latestLayers });
            if (!suspended && frameLoaded && latestZones) postToFrame('avalanche', { ...latestZones });
            if (!suspended && frameLoaded && latestSearchPin) postToFrame('searchPin', { ...latestSearchPin });
        } else if (data.type === 'customTaskReply') {
            if (!suspended) postToPage('customTaskReply', { requestId: data.requestId, mapId: data.mapId, reply: data.reply });
        } else if (data.type === 'customLayerStatus') {
            if (!suspended && latestLayers?.custom.some(item => item.id === data.id) && data.revision === latestLayers.revision) postToPage('customLayerStatus', { id: data.id, status: data.status });
        } else if (data.type === 'layerStatus') {
            const status = readLayerStatus(data);
            if (!suspended && status && status.revision === latestLayers?.revision) postToPage('layerStatus', status);
        } else if (data.type === 'layerCapture') {
            if (!suspended && frameLoaded) postToPage('layerCapture', { target: sentinelTarget(data.target) });
        } else if (data.type === 'layerBasemaps') {
            const choices = readBasemapChoices(data.choices);
            if (!suspended && choices.some(choice => choice.id === data.selection)) postToPage('layerBasemaps', { choices, selection: data.selection });
        } else if (data.type === 'layerMoveStart') {
            if (!suspended && frameLoaded) postToPage('layerMoveStart', {});
        } else if (data.type === 'layerView') {
            const bounds = overlayBounds(data.bounds);
            if (!suspended && frameLoaded && bounds && Number.isFinite(data.zoom) && data.zoom >= 0 && data.zoom <= 25) postToPage('layerView', { bounds, zoom: data.zoom, center: readMapCenter(data.center),
                ...(data.footer !== undefined ? { footer: readAttributionInset(data.footer) } : {}) });
        } else if (data.type === 'camera') {
            const camera = terrainCamera.clean(data.camera);
            if (camera) postToPage('camera', {
                camera,
                ...(Number.isSafeInteger(data.requestId) && data.requestId > 0
                    ? { requestId: data.requestId }
                    : {})
            });
        } else if (data.type === 'metrics') {
            postToPage('metrics', { navTop: data.navTop });
        } else if (data.type === 'view') {
            postToPage('view', { bearing: data.bearing, pitch: data.pitch });
        } else if (data.type === 'stats') {
            const stats = readTerrainStats(data);
            if (!suspended && frameLoaded && stats) postToPage('stats', { ...stats });
        } else if (data.type === 'statsClose') {
            if (!suspended && frameLoaded) postToPage('statsClose');
        } else if (data.type === 'peaksRequest') {
            postToPage('peaksRequest', { requestId: data.requestId, bounds: data.bounds });
        } else if (data.type === 'snowSelect') {
            if (suspended || !frameLoaded || typeof data.stationId !== 'string' || !/^\d{1,8}:[A-Z]{2}:SNTL$/.test(data.stationId)) return;
            window.postMessage({ __bpbPeakSnow: true, dir: 'toCS', type: 'select', stationId: data.stationId }, location.origin);
        } else if (data.type === 'locationContext' || data.type === 'locationDismiss') {
            if (suspended || !frameLoaded) return;
            const rect = frame.getBoundingClientRect();
            if (data.type === 'locationContext' && (!Number.isFinite(data.latitude) || Math.abs(data.latitude) > 90
                || !Number.isFinite(data.longitude) || Math.abs(data.longitude) > 180
                || !Number.isFinite(data.x) || data.x < 0 || data.x > rect.width
                || !Number.isFinite(data.y) || data.y < 0 || data.y > rect.height)) return;
            window.postMessage({ __bpbMapLocation: true, type: data.type === 'locationContext' ? 'context' : 'dismiss',
                map: 'terrain', latitude: data.latitude, longitude: data.longitude,
                x: rect.left + data.x, y: rect.top + data.y,
                ...(data.keyboard === true ? { keyboard: true } : {}),
                ...(data.type === 'locationContext' && data.source === 'search' ? { source: 'search' } : {}) }, location.origin);
        } else if (data.type === 'exit') {
            // Escape pressed while the cross-origin frame held focus. The page
            // never saw that key, so the frame asks for the ordinary return to
            // 2D; the coordinator still owns whether a stop is possible.
            postToPage('exit');
        } else if (data.type === 'error') {
            fail(data.reason);
        }
    });
})();
