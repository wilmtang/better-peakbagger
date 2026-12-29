// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — the GPX Analyzer panel's theme, as stylesheet text.
//
// The panel used to be themed by a JS PALETTES table applied as inline styles
// by applyPanelTheme(), while the floating 3D toggle sitting on the same map
// was themed by `data-theme` + src/terrain/terrain-map.css. Two theming systems
// on one surface. This is the one system: light values and their dark
// counterparts declared together as `--bpb-gpx-*` tokens, reassigned under the
// same `data-theme="dark"` attribute the toggle already uses.
//
// Stylesheet-as-a-JS-string rather than a manifest `css` entry, following
// src/theme/site-dark-css.js and src/ascent/ascent-filter.js: the analyzer's
// manifest entry runs in the MAIN world, and this keeps the panel's theme
// arriving with the code that builds the panel.
//
// The Chart.js colors are deliberately *not* here. Chart.js takes color values
// as JS options, not CSS, so a small palette survives in gpx-analyzer.js for
// exactly that — a genuine need for JS values, not a second copy of this one.

export const gpxPanelCss: string = `
#bpb-gpx-analysis {
    --bpb-gpx-panel-bg: #ffffff;
    --bpb-gpx-panel-border: #d3d3d3;
    --bpb-gpx-input-bg: #ffffff;
    --bpb-gpx-input-border: #8c8c8c;
    --bpb-gpx-text: #000000;
    --bpb-gpx-sub: #595959;
    --bpb-gpx-muted: #595959;
    --bpb-gpx-faint: #6b6b6b;
    --bpb-gpx-accent: #1f5597;
    --bpb-gpx-success: #1d6f42;
    --bpb-gpx-error: #a51d16;
}
#bpb-gpx-analysis[data-theme="dark"] {
    --bpb-gpx-panel-bg: #202224;
    --bpb-gpx-panel-border: #3a3f45;
    --bpb-gpx-input-bg: #2b2f34;
    --bpb-gpx-input-border: #74787c;
    --bpb-gpx-text: #e6e1d8;
    --bpb-gpx-sub: #b6b0a6;
    --bpb-gpx-muted: #9a948a;
    --bpb-gpx-faint: #9a948a;
    --bpb-gpx-accent: #7ab6ff;
    --bpb-gpx-success: #8bd3a8;
    --bpb-gpx-error: #ffb4ab;
}

#bpb-gpx-analysis {
    container: bpb-route-analysis / inline-size;
    color: var(--bpb-gpx-text);
    background: var(--bpb-gpx-panel-bg);
    border-color: var(--bpb-gpx-panel-border);
}
#bpb-route-explorer {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    gap: 10px 12px;
    inline-size: 100%;
    max-inline-size: 1500px;
    min-inline-size: 0;
    margin: 15px auto 0;
}
#bpb-route-explorer > .bpb-route-explorer__map-column {
    display: flex;
    flex: 0 1 auto;
    flex-direction: column;
    align-items: center;
    max-inline-size: 100%;
    min-inline-size: 0;
}
#bpb-route-explorer[data-layout="side"] > .bpb-route-explorer__map-column {
    position: sticky;
    inset-block-start: 8px;
}
#bpb-route-explorer[data-layout="stacked"] > .bpb-route-explorer__map-column {
    margin-inline: auto;
}
#bpb-route-explorer[data-layout="side"] > .bpb-route-explorer__map-column > #bpb-map-viewport {
    max-block-size: calc(100vh - 16px) !important;
}
#bpb-map-resize-handle {
    min-width: 0 !important;
    min-height: 0 !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 0 !important;
    background: transparent !important;
    box-shadow: none !important;
    outline: none !important;
    appearance: none !important;
}
#bpb-map-resize-handle .bpb-map-resize-grip {
    box-sizing: border-box;
    border-radius: 2px;
    opacity: 0.58;
}
#bpb-map-resize-handle .bpb-map-resize-grip::before,
#bpb-map-resize-handle .bpb-map-resize-grip::after {
    content: "";
    position: absolute;
    right: 1px;
    bottom: 2px;
    height: 2px;
    border-radius: 1px;
    background: currentColor;
    transform: rotate(45deg);
    transform-origin: right center;
}
#bpb-map-resize-handle .bpb-map-resize-grip::before {
    width: 14px;
}
#bpb-map-resize-handle .bpb-map-resize-grip::after {
    right: 7px;
    width: 7px;
}
#bpb-map-resize-handle:hover .bpb-map-resize-grip,
#bpb-map-resize-handle:active .bpb-map-resize-grip,
#bpb-map-resize-handle:focus-visible .bpb-map-resize-grip {
    opacity: 1;
}
#bpb-map-resize-handle:focus-visible .bpb-map-resize-grip {
    outline: 2px solid Highlight;
    outline-offset: 1px;
}
#bpb-route-explorer .bpb-route-explorer__map-details {
    inline-size: 100%;
    min-inline-size: 0;
    margin-block-start: 0;
    text-align: center;
}
#bpb-route-explorer > #bpb-gpx-analysis {
    flex: 1 1 400px;
    box-sizing: border-box;
    inline-size: auto;
    min-inline-size: min(400px, 100%);
    max-inline-size: none !important;
    margin-block-start: 0 !important;
}
@container bpb-route-analysis (max-width: 680px) {
    #bpb-route-explorer .bpb-sun-calculator__panel {
        block-size: calc(42.15rem + 1px);
    }
    #bpb-route-explorer .bpb-sun-calculator__layout {
        grid-template-columns: 1fr;
        grid-template-rows: 13.05rem 25.25rem;
        row-gap: 1.25rem;
        block-size: 39.55rem;
    }
    #bpb-route-explorer .bpb-sun-calculator__reading {
        grid-template-columns: minmax(8rem, 0.85fr) minmax(8.5rem, 1.15fr);
    }
}
@container bpb-route-analysis (max-width: 440px) {
    #bpb-route-explorer .bpb-sun-calculator__panel {
        block-size: calc(47.85rem + 1px);
        padding: 1rem 0.8rem 1.1rem;
    }
    #bpb-route-explorer .bpb-sun-calculator__layout {
        grid-template-rows: 13.05rem 31.45rem;
        block-size: 45.75rem;
    }
    #bpb-route-explorer .bpb-sun-calculator__reading {
        grid-template-columns: 1fr;
        grid-template-rows: 10rem 10.95rem 4.9rem 3.35rem;
        block-size: 31.45rem;
    }
    #bpb-route-explorer .bpb-sun-calculator__facts {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        grid-template-rows: 3.4rem 6.4rem;
        block-size: 10.95rem;
        inline-size: 100%;
    }
    #bpb-route-explorer .bpb-sun-calculator__moon { grid-column: 1 / -1; }
    #bpb-route-explorer .bpb-sun-calculator__compass { inline-size: min(10rem, 70%); }
}
#bpb-gpx-analysis .bpb-gpx-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin-bottom: 6px;
    text-align: left;
}
#bpb-gpx-analysis .bpb-gpx-summary { flex: 1 1 24em; min-width: 0; }
#bpb-gpx-analysis .bpb-gpx-controls { flex: 0 1 auto; }
#bpb-gpx-analysis .bpb-gpx-stats { color: var(--bpb-gpx-text); }
#bpb-gpx-analysis .bpb-gpx-stats[data-state="error"] { color: var(--bpb-gpx-error); }
#bpb-gpx-analysis .bpb-gpx-substats {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    flex: 1 0 100%;
    min-width: 0;
    align-content: start;
    gap: 2px;
    color: var(--bpb-gpx-sub);
    font: 0.85em/1.4 Tahoma, Geneva, sans-serif;
}
#bpb-gpx-analysis .bpb-gpx-substats:empty { display: none; }
#bpb-gpx-analysis .bpb-gpx-clock-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    box-sizing: border-box;
    gap: 8px 16px;
    margin: 0 0 8px;
    padding: 10px 0;
    border-block: 1px solid var(--bpb-gpx-panel-border);
    color: var(--bpb-gpx-sub);
    font: 0.85em/1.4 Tahoma, Geneva, sans-serif;
    text-align: left;
}
#bpb-gpx-analysis .bpb-gpx-clock-notice[hidden] { display: none; }
#bpb-gpx-analysis .bpb-gpx-clock-notice:not([hidden]) + .bpb-sun-calculator { margin-top: 0; border-top: 0; }
#bpb-gpx-analysis .bpb-gpx-clock-notice > p { flex: 1 1 18em; min-width: 0; margin: 0; }
#bpb-gpx-analysis .bpb-gpx-clock-notice strong { display: block; color: var(--bpb-gpx-text); }
#bpb-gpx-analysis .bpb-gpx-clock-choice {
    display: grid;
    grid-template-columns: 1fr 1fr;
    flex: 0 1 auto;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--bpb-gpx-input-border);
    border-radius: 3px;
}
/* The site dark theme restyles every button with !important; the choice must
   still show which reading is active. */
#bpb-gpx-analysis .bpb-gpx-clock-choice button {
    display: grid;
    align-content: center;
    justify-items: center;
    appearance: none;
    min-height: 44px;
    padding: 4px 14px;
    border: 2px solid transparent !important;
    border-radius: 3px;
    background: transparent !important;
    color: var(--bpb-gpx-sub) !important;
    font: inherit;
    line-height: 1.3;
    cursor: pointer;
}
#bpb-gpx-analysis .bpb-gpx-clock-time { color: var(--bpb-gpx-text); font-weight: 600; font-variant-numeric: tabular-nums; }
#bpb-gpx-analysis .bpb-gpx-clock-choice button:hover { background: var(--bpb-gpx-input-bg) !important; }
#bpb-gpx-analysis .bpb-gpx-clock-choice button[aria-pressed="true"] { border-color: var(--bpb-gpx-accent) !important; background: var(--bpb-gpx-input-bg) !important; }
#bpb-gpx-analysis .bpb-gpx-clock-choice button:focus-visible { outline: 3px solid var(--bpb-gpx-accent); outline-offset: 2px; }
#bpb-gpx-analysis .bpb-gpx-timing { display: flex; flex-wrap: wrap; gap: 2px 12px; }
#bpb-gpx-analysis .bpb-gpx-timezone { color: var(--bpb-gpx-muted); }
#bpb-gpx-analysis .bpb-gpx-metric-note { display: inline-flex; max-width: 100%; vertical-align: top; white-space: nowrap; }
#bpb-gpx-analysis .bpb-gpx-metric-note-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#bpb-gpx-analysis .bpb-gpx-point-count { flex: 0 0 auto; white-space: pre; }
@container bpb-route-analysis (max-width: 17em) {
    #bpb-gpx-analysis .bpb-gpx-metric-note { flex-wrap: wrap; gap: 2px 0; }
}
#bpb-gpx-analysis .bpb-gpx-segment-disclosure { flex: 0 0 auto; align-self: center; height: 1em; line-height: 1; margin-left: .5em; padding: 0; border: 0; background: none; color: var(--bpb-gpx-sub); font: inherit; line-height: 1; font-style: normal; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
#bpb-gpx-analysis .bpb-gpx-segment-disclosure:focus-visible,
#bpb-gpx-analysis .bpb-gpx-segment-view:focus-visible { outline: 2px solid var(--bpb-gpx-sub); outline-offset: 2px; }
#bpb-gpx-segment-details { flex: 1 0 100%; box-sizing: border-box; min-width: 0; padding: 10px 0; margin-bottom: 10px; border-block: 1px solid var(--bpb-gpx-panel-border); color: var(--bpb-gpx-sub); font: 13px/1.5 Tahoma, Geneva, sans-serif; }
#bpb-gpx-segment-details[hidden] { display: none; }
#bpb-gpx-segment-details p { margin: 0 0 8px; }
#bpb-gpx-segment-details ul { padding-left: 20px; margin: 0 0 8px; }
#bpb-gpx-analysis .bpb-gpx-segment-view { padding: 5px 10px; border: 1px solid var(--bpb-gpx-input-border); border-radius: 3px; background: var(--bpb-gpx-input-bg); color: var(--bpb-gpx-text); cursor: pointer; }
#bpb-gpx-analysis .bpb-gpx-segment-view { display: grid; margin-bottom: 8px; }
#bpb-gpx-analysis .bpb-gpx-segment-view[hidden] { display: none !important; }
#bpb-gpx-analysis .bpb-gpx-segment-view > span, #bpb-gpx-analysis .bpb-gpx-segment-view::after { grid-area: 1 / 1; }
#bpb-gpx-analysis .bpb-gpx-segment-view::after { content: attr(data-label); visibility: hidden; }
#bpb-gpx-analysis .bpb-gpx-hint { color: var(--bpb-gpx-faint); }
#bpb-gpx-analysis .bpb-gpx-hint[data-state="success"] {
    color: var(--bpb-gpx-success);
    font-weight: 600;
}
#bpb-gpx-analysis .bpb-gpx-hint[data-state="error"] {
    color: var(--bpb-gpx-error);
    font-weight: 600;
}
#bpb-gpx-analysis .bpb-gpx-control-label { color: var(--bpb-gpx-sub); }
#bpb-gpx-analysis .bpb-gpx-controls[hidden],
#bpb-gpx-analysis .bpb-gpx-coordinate-controls[hidden] { display: none !important; }
#bpb-gpx-analysis #bpb-gpx-units {
    color: var(--bpb-gpx-text);
    background: var(--bpb-gpx-input-bg);
    border-color: var(--bpb-gpx-input-border);
}
#bpb-gpx-analysis input[type="color"] {
    background: var(--bpb-gpx-input-bg);
    border-color: var(--bpb-gpx-input-border);
}
#bpb-gpx-analysis .bpb-gpx-coordinate-controls {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-start;
    align-items: flex-start;
    align-content: flex-start;
    gap: 5px 8px;
    margin: 0 0 8px;
}
#bpb-gpx-analysis .bpb-gpx-copy-coordinates {
    appearance: none;
    color: var(--bpb-gpx-text);
    background: var(--bpb-gpx-input-bg);
    border: 1px solid var(--bpb-gpx-input-border);
    border-radius: 3px;
    padding: 3px 7px;
    font: inherit;
    font-size: 0.8em;
    cursor: pointer;
}
#bpb-gpx-analysis .bpb-gpx-retry {
    appearance: none;
    margin-top: 8px;
    color: var(--bpb-gpx-text);
    background: var(--bpb-gpx-input-bg);
    border: 1px solid var(--bpb-gpx-input-border);
    border-radius: 3px;
    padding: 4px 9px;
    font: inherit;
    font-family: Tahoma, Geneva, sans-serif;
    cursor: pointer;
}
#bpb-gpx-analysis .bpb-gpx-retry:hover { border-color: var(--bpb-gpx-accent); }
#bpb-gpx-analysis .bpb-gpx-retry:focus-visible {
    outline: 3px solid var(--bpb-gpx-accent);
    outline-offset: 2px;
}
#bpb-gpx-analysis .bpb-gpx-copy-coordinates:hover:not(:disabled) {
    border-color: var(--bpb-gpx-accent);
}
#bpb-gpx-analysis .bpb-gpx-copy-coordinates:disabled {
    cursor: default;
    opacity: 0.55;
}
#bpb-gpx-analysis .bpb-gpx-copy-coordinates:focus-visible,
#bpb-gpx-analysis #bpb-gpx-units:focus-visible,
#bpb-gpx-analysis .bpb-gpx-chart-legend button:focus-visible,
#bpb-gpx-analysis canvas:focus-visible,
#bpb-gpx-analysis .bpb-gpx-coordinate-fallback:focus-visible {
    outline: 3px solid var(--bpb-gpx-accent);
    outline-offset: 2px;
}
#bpb-gpx-analysis .bpb-gpx-chart-legend {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
    margin: 0 0 5px;
    font-family: Tahoma, Geneva, sans-serif;
}
#bpb-gpx-analysis .bpb-gpx-chart-legend[hidden] { display: none; }
#bpb-gpx-analysis .bpb-gpx-chart-legend button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    appearance: none;
    color: var(--bpb-gpx-text);
    background: transparent;
    border: 1px solid transparent;
    border-radius: 3px;
    padding: 4px 8px;
    font: inherit;
    font-size: 0.8em;
    cursor: pointer;
}
#bpb-gpx-analysis .bpb-gpx-chart-legend button:hover {
    border-color: var(--bpb-gpx-input-border);
}
#bpb-gpx-analysis .bpb-gpx-chart-legend button[aria-pressed="false"] {
    color: var(--bpb-gpx-muted);
    text-decoration: line-through;
    opacity: 0.72;
}
#bpb-gpx-analysis .bpb-gpx-legend-swatch {
    width: 9px;
    height: 9px;
    border: 1px solid var(--bpb-gpx-panel-bg);
    border-radius: 50%;
    box-shadow: 0 0 0 1px currentColor;
}
#bpb-gpx-analysis .bpb-gpx-coordinate-controls .bpb-gpx-hint {
    flex: 1 1 300px;
    text-align: left;
}
#bpb-gpx-analysis .bpb-gpx-coordinate-fallback {
    box-sizing: border-box;
    flex: 1 0 100%;
    min-width: 0;
    color: var(--bpb-gpx-text);
    background: var(--bpb-gpx-input-bg);
    border: 1px solid var(--bpb-gpx-input-border);
    border-radius: 3px;
    padding: 4px 6px;
    font: inherit;
    font-size: 0.8em;
}

@media (max-width: 600px) {
    #bpb-gpx-analysis .bpb-gpx-controls {
        justify-content: flex-start !important;
    }
    #bpb-gpx-analysis .bpb-gpx-chart-legend {
        justify-content: flex-start;
    }
}
`;
