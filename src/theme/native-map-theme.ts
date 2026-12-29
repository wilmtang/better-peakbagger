// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createMapFrameLifecycle } from '../gpx/map-frame-lifecycle.ts';

export interface NativeMapThemeOptions {
    document: Document;
}

export interface NativeMapTheme {
    setTheme(value: unknown): void;
    dispose(): void;
}

// Shared by top-level Leaflet maps and the native MasterMap iframe. Repaint
// controls and popups only; the full site theme would repaint the map itself.
export const nativeMapDarkCss = `
html[data-bpb-theme="dark"] .leaflet-control-zoom {
    color-scheme: dark;
    background: #26282a !important;
    border-color: #74787c !important;
}
html[data-bpb-theme="dark"] .leaflet-control-zoom a {
    background: #26282a !important;
    color: #e4e4e2 !important;
    border-color: #404346 !important;
}
html[data-bpb-theme="dark"] .leaflet-control-zoom a:hover,
html[data-bpb-theme="dark"] .leaflet-control-zoom a:focus {
    background: #363a3d !important;
}
html[data-bpb-theme="dark"] .leaflet-control-zoom a.leaflet-disabled {
    color: #94979a !important;
}
html[data-bpb-theme="dark"] .leaflet-control-zoom a:focus-visible {
    outline: 2px solid #7ab6ff;
    outline-offset: -2px;
}
html[data-bpb-theme="dark"] .leaflet-control-attribution {
    background: rgb(27 28 30 / 82%) !important;
    color: #e4e4e2 !important;
}
html[data-bpb-theme="dark"] .leaflet-control-attribution a {
    color: #7ab6ff !important;
}
html[data-bpb-theme="dark"] #selmap,
html[data-bpb-theme="dark"] #selmap optgroup,
html[data-bpb-theme="dark"] #selmap option {
    color-scheme: dark;
    background: #1b1c1e !important;
    color: #e4e4e2 !important;
}
html[data-bpb-theme="dark"] #selboxdiv {
    color-scheme: dark;
    background: #26282a !important;
    color: #e4e4e2 !important;
    border-color: #404346 !important;
}
/* Chrome moves the arrow of a recolored select against its border, so draw it.
   The padding keeps each browser's native size: a theme change moves nothing. */
html[data-bpb-theme="dark"] #selmap {
    border-color: #74787c !important;
    appearance: none;
    padding: 1px 12px 1px 4px;
    background: #1b1c1e url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='m3 4.5 3 3 3-3' fill='none' stroke='%23a9a9a6' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") right 1px center / 12px 12px no-repeat !important;
}
@supports (-moz-appearance: none) {
    html[data-bpb-theme="dark"] #selmap { padding-right: 22px; background-position-x: right 5px !important; }
}
/* The palette replaces the dark fill but not the arrow. This grey suits both. */
@media (forced-colors: active) {
    html[data-bpb-theme="dark"] #selmap { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='m3 4.5 3 3 3-3' fill='none' stroke='%23808080' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") !important; }
}
html[data-bpb-theme="dark"] #selmap:focus-visible {
    outline: 2px solid #7ab6ff;
    outline-offset: -2px;
}
html[data-bpb-theme="dark"] .leaflet-popup { color-scheme: dark; }
html[data-bpb-theme="dark"] .leaflet-popup-content-wrapper,
html[data-bpb-theme="dark"] .leaflet-popup-tip {
    background: #26282a !important;
    color: #e4e4e2 !important;
}
html[data-bpb-theme="dark"] .leaflet-popup a:not(.leaflet-popup-close-button) {
    color: #7ab6ff !important;
}
html[data-bpb-theme="dark"] .leaflet-popup a.leaflet-popup-close-button {
    color: #e4e4e2 !important;
}
html[data-bpb-theme="dark"] .leaflet-popup button {
    background: #363a3d !important;
    color: #e4e4e2 !important;
    border-color: #74787c !important;
}
html[data-bpb-theme="dark"] .leaflet-popup a:focus-visible,
html[data-bpb-theme="dark"] .leaflet-popup button:focus-visible {
    outline: 2px solid #7ab6ff;
    outline-offset: 2px;
}
`;

export const createNativeMapTheme = ({ document: ownerDocument }: NativeMapThemeOptions): NativeMapTheme => {
    let theme = 'light';
    const lifecycle = createMapFrameLifecycle({
        selector: 'iframe[src*="mastermap.aspx" i]',
        document: ownerDocument,
        MutationObserver: ownerDocument.defaultView?.MutationObserver,
    } as Parameters<typeof createMapFrameLifecycle>[0]);
    const apply = (frame: Element | null | undefined) => {
        if (!frame) return;
        const iframe = frame as HTMLIFrameElement;
        try {
            const url = new URL(iframe.src, ownerDocument.baseURI);
            if (url.protocol !== 'https:' || url.origin !== ownerDocument.location.origin
                || !/\/mastermap\.aspx$/i.test(url.pathname)) return;
            const doc = iframe.contentDocument;
            if (!doc?.documentElement) return;
            // Install the sheet before its theme attribute, including after a
            // native map reload. Never inject the broad site/early fallback.
            if (!doc.getElementById('bpb-native-map-popup-theme')) {
                const style = doc.createElement('style');
                style.id = 'bpb-native-map-popup-theme';
                style.textContent = nativeMapDarkCss;
                (doc.head || doc.documentElement).append(style);
            }
            doc.documentElement.setAttribute('data-bpb-theme', theme);
        } catch { /* A map navigating away from this origin is not ours. */ }
    };
    lifecycle.subscribe(({ frame }: { frame?: Element | null }) => apply(frame));
    lifecycle.start();
    return {
        setTheme(value: unknown) { theme = value === 'dark' ? 'dark' : 'light'; apply(lifecycle.current()); },
        dispose: () => lifecycle.dispose(),
    };
};
