// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — GPX Analyzer content script.
// Runs in the page's MAIN world (see manifest.json) so it can read the raw GPX
// link and reach into Peakbagger's same-origin MasterMap iframe for the hover
// marker. Chart.js (vendor/chart.umd.min.js) and the pure metrics pipeline
// (src/gpx/gpx-metrics.js) are loaded immediately before this file, so the globals
// `Chart` and `BPBGpxMetrics` are available here.
//
// The MAIN world cannot read chrome.storage, so preferences come from the
// isolated-world bridge (src/settings/bridge.js) over window.postMessage. Affected map
// and chart surfaces update live when settings change.

import { insetSelectArrow } from '../ui/select-arrow.ts';
import { gpxParse as GpxParse, type ParsedQualityTrackPoint } from './gpx-parse.ts';
import {
    gpxMetrics as GpxMetrics,
    type AdjustedMetricPoint,
    type ComputeMetricsResult,
    type ElevationQuality,
    type RouteMetricPoint,
    type TimeQuality,
} from './gpx-metrics.ts';
import {
    diagnoseGpxSegments,
    diagnosticMetricInputs,
    type GpxSegmentDiagnostics,
    type SegmentDispositionReason,
} from './gpx-segment-diagnostics.ts';
import { peakbaggerError as PeakbaggerError } from '../peakbagger/peakbagger-error.ts';
import { fetchPeakbaggerDocument } from '../peakbagger/peakbagger-request.ts';
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { themeResolve as ThemeResolve } from '../theme/theme-resolve.ts';
import { pageSettingsClient as PageSettingsClient, type PageSettingsValues } from '../settings/page-settings-client.ts';
import { peakMarkers } from '../maps/peak-markers.ts';
import { mountainTime as MountainTime, type MountainZone } from '../time/mountain-time.ts';
import { terrainBasemap } from '../terrain/terrain-basemap.ts';
import { terrainCompass as TerrainCompass, type TerrainCompassControl } from '../terrain/terrain-compass.ts';
import { terrainCoordinator as TerrainCoordinator } from '../terrain/terrain-coordinator.ts';
import { terrainFailure as TerrainFailure } from '../terrain/terrain-failure.ts';
import { units as Units, type UnitMeasurementKey } from '../ui/units.ts';
import { pageLifecycle as PageLifecycle } from '../ui/page-lifecycle.ts';
import { mapViewport as MapViewport } from './map-viewport.ts';
import { mapFrameLifecycle as MapFrameLifecycle, type MapFrameChangeDetail } from './map-frame-lifecycle.ts';
import { createNativeZoomFollow } from '../terrain/native-zoom-follow.ts';
import { mapOverlay as MapOverlay } from './map-overlay.ts';
import { gpxPanelCss } from './gpx-panel-css.ts';
import { ascentPage as AscentPage } from '../ascent/ascent-page.ts';
import { sunState as SunState, type SunStateSnapshot } from '../sun/sun-state.ts';
import { sunCalculator as SunCalculator, type SunCalculator as SunCalculatorControl } from '../sun/sun-calculator.ts';
import { ascentSummitSun as AscentSummitSun } from '../sun/ascent-summit-sun.ts';
import { createGpxTimeCursorPublisher } from './gpx-time-cursor.ts';
import { suggestLocalClock, type LocalClockReading } from './gpx-local-clock.ts';

type ChartSeries = 'distance' | 'time';
type ChartMode = 'elevation' | 'progress' | 'route';
type AnalyzerAdjustedPoint = AdjustedMetricPoint & { sourcePointId?: string };
type AnalyzerRoutePoint = RouteMetricPoint & { sourcePointId?: string };
type AnalyzerPoint = AnalyzerAdjustedPoint | AnalyzerRoutePoint;
type AnalyzerMetrics = Omit<ComputeMetricsResult, 'points' | 'routePoints' | 'timePoints'> & {
    points: AnalyzerAdjustedPoint[];
    routePoints: AnalyzerRoutePoint[];
    timePoints: AnalyzerRoutePoint[];
};
type AnalyzerMetricsState = AnalyzerMetrics | {
    distanceM: number;
    gainM: number;
    rawDistanceM: number;
    rawGainM: number;
    points?: undefined;
    routePoints?: undefined;
    timePoints?: undefined;
    coordinateQuality?: undefined;
    elevationQuality?: undefined;
    timeQuality?: undefined;
};

interface ChartDatum<TPoint = AnalyzerPoint> {
    x: number;
    y: number | null;
    _raw: TPoint | null;
}

interface ChartDataset {
    label: string;
    data: ChartDatum<AnalyzerPoint>[];
    hidden?: boolean;
    _bpbSeries: ChartSeries;
    borderColor: string;
    backgroundColor: string;
    borderWidth: number;
    fill: boolean;
    tension: number;
    yAxisID: string;
    xAxisID: string;
    pointRadius: (context: { raw?: ChartDatum<AnalyzerPoint> }) => number;
    pointHoverRadius: number;
    hitRadius: number;
}

interface ChartActiveElement {
    datasetIndex: number;
    index: number;
}

interface ChartTooltipItem {
    raw: ChartDatum<AnalyzerPoint>;
    dataset: ChartDataset;
    parsed: { y: number | null };
}

interface ChartInteractionOptions {
    mode: 'index' | 'nearest';
    intersect: boolean;
    axis?: 'xy';
}

interface ChartOptionsConfig {
    responsive: boolean;
    maintainAspectRatio: boolean;
    animation: false;
    interaction: ChartInteractionOptions;
    onHover: (event: Event | { type?: string } | null | undefined, activeElements: readonly ChartActiveElement[]) => void;
    plugins: {
        legend: { display: boolean };
        tooltip: {
            filter: (tooltipItem: unknown, index: number) => boolean;
            callbacks: {
                title: (items: readonly ChartTooltipItem[]) => string;
                label: (item: ChartTooltipItem) => string;
                afterBody: (items: readonly ChartTooltipItem[]) => string[];
            };
        };
    };
    scales: Record<string, unknown>;
}

interface ChartInstance {
    data: { datasets: ChartDataset[] };
    options: ChartOptionsConfig;
    destroy(): void;
    update(mode?: string): void;
    isDatasetVisible?(index: number): boolean;
    setDatasetVisibility?(index: number, visible: boolean): void;
    getElementsAtEventForMode?(
        event: Event,
        mode: string,
        options: { intersect: boolean; axis?: string },
        useFinalPosition: boolean,
    ): ChartActiveElement[];
}

interface LeafletCircleMarker {
    _map?: LeafletMap | null;
    remove?(): unknown;
    setLatLng(latlng: [number, number]): unknown;
    setStyle(style: {
        color?: string;
        fillColor?: string;
        opacity: number;
        fillOpacity: number;
    }): unknown;
    addTo(map: LeafletMap): LeafletCircleMarker;
}

interface LeafletMap {
    removeLayer?(layer: LeafletCircleMarker): unknown;
}

interface MasterMapWindow extends Window {
    mapsPlaceholder?: LeafletMap;
    L?: {
        circleMarker(
            latlng: [number, number],
            options: {
                radius: number;
                color: string;
                fillColor: string;
                fillOpacity: number;
                opacity: number;
                weight: number;
            },
        ): LeafletCircleMarker;
    };
}

interface TerrainPageMessage {
    __bpbTerrain?: unknown;
    dir?: unknown;
    type?: string;
    enabled?: unknown;
    camera?: unknown;
    navTop?: unknown;
    bearing?: unknown;
    pitch?: unknown;
    requestId?: unknown;
    reason?: unknown;
}

declare const Chart: new (
    context: CanvasRenderingContext2D | null,
    config: {
        type: 'line';
        data: { datasets: ChartDataset[] };
        options: ChartOptionsConfig;
    },
) => ChartInstance;

// Chart remains a separately-loaded vendor global (see manifest). The mountain
// time module owns the bundled offline timezone resolver.
const run = async () => {
    const { METERS_PER_MILE, FEET_PER_METER } = Units;
    const MAP_VIEWPORT_MIN_WIDTH = Schema.BOUNDS.viewportWidth.min;
    const MAP_VIEWPORT_MAX_WIDTH = Schema.BOUNDS.viewportWidth.max;
    const MAP_VIEWPORT_MIN_HEIGHT = Schema.BOUNDS.viewportHeight.min;
    const MAP_VIEWPORT_MAX_HEIGHT = Schema.BOUNDS.viewportHeight.max;
    const COARSE_MAP_RESIZE_TARGET = typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: coarse)').matches;
    const MAP_RESIZE_RAIL_HEIGHT = COARSE_MAP_RESIZE_TARGET ? 44 : 16;
    const MAP_RESIZE_TARGET_SIZE = COARSE_MAP_RESIZE_TARGET ? 44 : 24;
    const COORDINATE_HINT = 'Click the chart or use \u2190/\u2192 to select a point';
    const SUN_SELECTION_PROMPT = 'Select a chart point to calculate the Sun and Moon.';
    const MAP_RESIZE_PERSIST_DELAY_MS = 400;
    // === Better Peakbagger: theming + centralized settings (via bridge) ===
    // Chart.js takes colors as JS options, not CSS, so these have to stay in
    // JS. Everything the panel's *DOM* is painted with moved to
    // src/gpx/gpx-panel-css.js, so this is no longer a second theming system
    // beside a stylesheet — it is the one place JS values are genuinely needed.
    const CHART_PALETTES = {
        light: { chartText: '#666666', chartGrid: 'rgba(0,0,0,0.1)', axisTitle: '#000000', timeAxis: '#007fb6' },
        dark: { chartText: '#b6b0a6', chartGrid: 'rgba(255,255,255,0.12)', axisTitle: '#e6e1d8', timeAxis: '#6ab0de' }
    };
    const effectiveTheme = (preference: unknown) => ThemeResolve.resolve(preference);

    // The isolated bridge owns storage; this MAIN-world client owns optimistic
    // ordering, acknowledgement deadlines, and rollback notifications.
    const BPB = PageSettingsClient.create({ fallback: Schema.clean({}) });

    const detectPageMetric = () => {
        const elevTd = Array.from(document.querySelectorAll('td')).find(td => td.textContent?.trim() === 'Elevation:');
        return !!(elevTd && elevTd.nextElementSibling && /^[\d,.]+\s*m/.test(elevTd.nextElementSibling.textContent?.trim() || ''));
    };
    const unitPreference = (settings: unknown) => {
        const clean = Schema.clean(settings);
        return clean.distanceUnits === clean.elevationUnits ? clean.distanceUnits : 'custom';
    };
    // detectPageMetric reads this page's own Elevation cell; the preference
    // logic around it belongs to the shared resolver, not to a second copy.
    const resolveUnits = (settings: unknown, measurement: UnitMeasurementKey) => Units.resolveUnits(
        Schema.clean(settings),
        () => (detectPageMetric() ? Units.METRIC : Units.IMPERIAL), measurement
    );
    // Which series to show on load. Only the initial visibility is bound to the
    // setting; the legend's own click handler toggles visibility for the current
    // view without writing it back, so a temporary peek never changes the pref.
    const resolveChartSeries = (settings: PageSettingsValues) => Schema.chartDefaultSeries(settings.chartDefaultSeries);
    // Settings arrive over postMessage, so they are re-validated here rather
    // than trusted; the shared schema keeps those checks identical to the ones
    // src/settings/settings.js applies on the way into storage.
    const resolveMapRouteStyle = Schema.routeStyleFromSettings;
    const resolveMapViewportSize = Schema.viewportSizeFromSettings;
    const resolveTerrainCacheLimitMb = (settings: PageSettingsValues) => Schema.terrainCacheLimitMb(settings.terrainCacheLimitMb);

    const initChart = async () => {
        // 1. Locate GPX link and build UI. The link text is the primary signal;
        // match the href (GPXFile.aspx, plus the legacy GetAscentGPX.aspx) as a
        // fallback so a future rewording does not silently disable the analyzer.
        const gpxLink = Array.from(document.querySelectorAll('a')).find(a =>
            (a.textContent || '').includes('Download this GPS track')
            || /GPXFile\.aspx|GetAscentGPX\.aspx/i.test(a.getAttribute('href') || ''));
        // Without a stored track, Sun & Moon still has the summit and the
        // ascent date. This predicate keeps exactly one owner per page, and
        // the summit card takes over BPB: nothing below runs on this path.
        if (!gpxLink) {
            await AscentSummitSun.mount({ pageSettings: BPB });
            return;
        }

        await BPB.init();

        const MAP_IFRAME_SELECTOR = 'iframe[src*="MasterMap.aspx"], iframe[src*="mastermap.aspx"]';
        const frameLifecycle = MapFrameLifecycle.create({ selector: MAP_IFRAME_SELECTOR });
        const currentMapIframe = () => frameLifecycle.current();
        let terrainCoordinator: ReturnType<typeof TerrainCoordinator.create> | null = null;
        let routeExplorer: HTMLDivElement | null = null;
        let mapColumn: HTMLDivElement | null = null;
        let mapViewport: HTMLElement | null = null;
        let syncRouteExplorerLayout = () => {};

        // Resize, persist, and Leaflet invalidation now live in
        // src/gpx/map-viewport.js. Bounds come from the settings schema rather
        // than a local copy, and the debounced persist is the module's, so this
        // file only says what to do with the result.
        const viewport = MapViewport.create({
            iframe: currentMapIframe(),
            size: resolveMapViewportSize(BPB.get()),
            bounds: {
                minWidth: MAP_VIEWPORT_MIN_WIDTH,
                maxWidth: MAP_VIEWPORT_MAX_WIDTH,
                minHeight: MAP_VIEWPORT_MIN_HEIGHT,
                maxHeight: MAP_VIEWPORT_MAX_HEIGHT,
            },
            railHeight: MAP_RESIZE_RAIL_HEIGHT,
            targetSize: MAP_RESIZE_TARGET_SIZE,
            persistDelayMs: MAP_RESIZE_PERSIST_DELAY_MS,
            onPersist: size => BPB.set({
                mapViewportWidth: size.width,
                mapViewportHeight: size.height
            }),
            onInvalidated: () => {
                syncRouteExplorerLayout();
                terrainCoordinator?.position();
            },
            // The map gains a shrink-wrapped flex column after the analyzer
            // mounts. Resize against the full route explorer so dragging can
            // still grow the map until the layout naturally wraps.
            getResizeBoundary: () => routeExplorer || mapViewport?.parentElement,
        });
        mapViewport = viewport.element;
        const scheduleMapInvalidate = viewport.scheduleInvalidate;
        const applyMapViewportSize = viewport.applySize;

        if (!document.getElementById('bpb-gpx-panel-style')) {
            const panelStyle = document.createElement('style');
            panelStyle.id = 'bpb-gpx-panel-style';
            panelStyle.textContent = gpxPanelCss;
            document.head.appendChild(panelStyle);
        }

        const container = document.createElement('div');
        container.id = 'bpb-gpx-analysis';
        // Colors come from gpx-panel-css.js; only layout stays inline.
        Object.assign(container.style, { marginTop: '15px', padding: '10px', borderWidth: '1px', borderStyle: 'solid', maxWidth: '800px' });

        const headerBox = document.createElement('div');
        headerBox.className = 'bpb-gpx-header';

        const statsContainer = document.createElement('div');
        statsContainer.className = 'bpb-gpx-summary';
        const stats = document.createElement('div');
        stats.className = 'bpb-gpx-stats';
        stats.setAttribute('role', 'status');
        stats.setAttribute('aria-live', 'polite');
        stats.setAttribute('aria-atomic', 'true');
        Object.assign(stats.style, { fontFamily: 'Tahoma, Geneva, sans-serif', fontWeight: 'bold' });
        stats.textContent = 'Analyzing GPX data…';

        const subStats = document.createElement('div');
        subStats.className = 'bpb-gpx-substats';

        const retryButton = document.createElement('button');
        retryButton.className = 'bpb-gpx-retry';
        retryButton.type = 'button';
        retryButton.textContent = 'Try loading again';
        retryButton.hidden = true;

        statsContainer.append(retryButton, stats);

        const segmentDetailsButton = document.createElement('button');
        segmentDetailsButton.type = 'button';
        segmentDetailsButton.className = 'bpb-gpx-segment-disclosure';
        segmentDetailsButton.setAttribute('aria-expanded', 'false');
        segmentDetailsButton.setAttribute('aria-controls', 'bpb-gpx-segment-details');
        const segmentDetails = document.createElement('section');
        segmentDetails.id = 'bpb-gpx-segment-details';
        segmentDetails.setAttribute('aria-label', 'GPX segment interpretation');
        segmentDetails.hidden = true;
        const segmentExplanation = document.createElement('div');
        const segmentViewButton = document.createElement('button');
        segmentViewButton.type = 'button';
        segmentViewButton.className = 'bpb-gpx-segment-view';
        const segmentViewLabel = document.createElement('span');
        segmentViewButton.append(segmentViewLabel);
        segmentViewButton.dataset.label = 'Show all source segments';
        segmentDetails.append(segmentViewButton, segmentExplanation);
        segmentDetailsButton.addEventListener('click', () => {
            segmentDetails.hidden = !segmentDetails.hidden;
            segmentDetailsButton.setAttribute('aria-expanded', String(!segmentDetails.hidden));
        });

        // Both readings stay visible and nothing here changes but the pressed
        // state, so choosing one cannot resize the notice or move a button.
        const clockNotice = document.createElement('section');
        clockNotice.className = 'bpb-gpx-clock-notice';
        clockNotice.setAttribute('aria-label', 'Uploaded GPX time zone');
        clockNotice.hidden = true;
        const clockText = document.createElement('p');
        const clockTitle = document.createElement('strong');
        clockTitle.textContent = 'The uploaded GPX may have the wrong time zone.';
        clockText.append(clockTitle, ' It may label local time as UTC. Choose the start time that fits this trip.');
        const clockChoice = document.createElement('div');
        clockChoice.className = 'bpb-gpx-clock-choice';
        clockChoice.setAttribute('role', 'group');
        clockChoice.setAttribute('aria-label', 'Start time');
        const clockOption = (reading: 'recorded' | 'local', label: string) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.reading = reading;
            const caption = document.createElement('span');
            caption.textContent = label;
            const time = document.createElement('span');
            time.className = 'bpb-gpx-clock-time';
            button.append(caption, ' ', time);
            clockChoice.append(button);
            return { button, time };
        };
        const recordedClock = clockOption('recorded', 'As recorded');
        const localClockOption = clockOption('local', 'As local time');
        clockNotice.append(clockText, clockChoice);

        const controlsContainer = document.createElement('div');
        controlsContainer.className = 'bpb-gpx-controls';
        controlsContainer.hidden = true;
        Object.assign(controlsContainer.style, {
            display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end',
            alignItems: 'center', gap: '6px 10px'
        });

        const unitSelect = document.createElement('select');
        insetSelectArrow(unitSelect);
        unitSelect.id = 'bpb-gpx-units';
        unitSelect.setAttribute('aria-label', 'Distance and elevation');
        unitSelect.title = 'Distance & elevation';
        Object.assign(unitSelect.style, { paddingBlock: '2px', paddingLeft: '8px', borderRadius: '3px', borderWidth: '1px', borderStyle: 'solid', cursor: 'pointer' });
        const unitOption = (value: string, label: string) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            return option;
        };
        unitSelect.append(
            unitOption('default', 'Default units'),
            unitOption('imperial', 'mi / ft'),
            unitOption('metric', 'km / m')
        );
        const customUnitOption = unitOption('custom', 'Custom');
        customUnitOption.disabled = true;
        unitSelect.append(customUnitOption);

        // A floating control on the map itself (bottom-right, stacked just above
        // the zoom controls), styled by src/terrain/terrain-map.css. Clicking flips the
        // map between 2D and 3D in place. Placed into the map viewport below so
        // it overlays both the native map and the terrain frame.
        const terrainButton = document.createElement('button');
        terrainButton.id = 'bpb-terrain-toggle';
        terrainButton.className = 'bpb-map-3d-toggle';
        terrainButton.type = 'button';
        terrainButton.disabled = true;
        terrainButton.textContent = '3D';
        terrainButton.title = 'Available after the GPX route loads';
        terrainButton.setAttribute('aria-label', '3D terrain available after the route loads');
        terrainButton.setAttribute('aria-pressed', 'false');

        const routeStyleControls = document.createElement('div');
        routeStyleControls.className = 'bpb-gpx-route-style-controls';
        Object.assign(routeStyleControls.style, {
            display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8em'
        });

        const createColorControl = (id: string, text: string) => {
            const label = document.createElement('label');
            label.className = 'bpb-gpx-control-label';
            Object.assign(label.style, { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' });
            label.htmlFor = id;
            const caption = document.createElement('span');
            caption.textContent = text;
            const input = document.createElement('input');
            input.id = id;
            input.type = 'color';
            input.setAttribute('aria-label', `${text} color`);
            Object.assign(input.style, { width: '26px', height: '22px', padding: '2px', borderWidth: '1px', borderStyle: 'solid', borderRadius: '3px', cursor: 'pointer' });
            label.append(caption, input);
            routeStyleControls.append(label);
            return { label, input };
        };

        const routeColorControl = createColorControl('bpb-map-route-color', 'Route');
        const routeCasingColorControl = createColorControl('bpb-map-route-casing-color', 'Outline');

        const coordinateControls = document.createElement('div');
        coordinateControls.className = 'bpb-gpx-coordinate-controls';
        coordinateControls.hidden = true;

        const copyCoordinatesButton = document.createElement('button');
        copyCoordinatesButton.id = 'bpb-gpx-copy-coordinates';
        copyCoordinatesButton.className = 'bpb-gpx-copy-coordinates';
        copyCoordinatesButton.type = 'button';
        copyCoordinatesButton.disabled = true;
        copyCoordinatesButton.textContent = 'Copy coordinates';

        const hintText = document.createElement('div');
        hintText.id = 'bpb-gpx-coordinate-status';
        hintText.className = 'bpb-gpx-hint';
        hintText.setAttribute('role', 'status');
        hintText.setAttribute('aria-live', 'polite');
        Object.assign(hintText.style, { fontSize: '0.8em' });
        hintText.textContent = COORDINATE_HINT;

        const coordinateFallback = document.createElement('input');
        coordinateFallback.className = 'bpb-gpx-coordinate-fallback';
        coordinateFallback.type = 'text';
        coordinateFallback.readOnly = true;
        coordinateFallback.hidden = true;
        coordinateFallback.setAttribute('aria-label', 'Selected coordinates');

        coordinateControls.append(copyCoordinatesButton, hintText, coordinateFallback);
        controlsContainer.append(unitSelect, routeStyleControls);
        // Keep the source-view action above metrics that can wrap differently
        // when switching between source and interpreted tracks.
        headerBox.append(segmentDetails, statsContainer, controlsContainer, subStats);
        const terrainMessage = document.createElement('div');
        terrainMessage.id = 'bpb-terrain-message';
        terrainMessage.setAttribute('role', 'status');
        terrainMessage.setAttribute('aria-live', 'polite');
        Object.assign(terrainMessage.style, {
            display: 'none', margin: '0 0 10px', padding: '7px 9px',
            fontFamily: 'Tahoma, Geneva, sans-serif', fontSize: '0.88em'
        });

        const canvasContainer = document.createElement('div');
        canvasContainer.hidden = true;
        Object.assign(canvasContainer.style, { position: 'relative', height: '300px', width: '100%' });

        const canvas = document.createElement('canvas');

        const chartLegend = document.createElement('div');
        chartLegend.id = 'bpb-gpx-chart-legend';
        chartLegend.className = 'bpb-gpx-chart-legend';
        chartLegend.setAttribute('role', 'group');
        chartLegend.setAttribute('aria-label', 'Chart series');
        chartLegend.hidden = true;

        canvasContainer.append(canvas);
        container.append(headerBox, terrainMessage, chartLegend, canvasContainer, coordinateControls, clockNotice);
        const ascentDate = AscentPage.parseDate(document);
        const sunState = SunState.create();
        let sunCalculator: SunCalculatorControl | null = null;
        let hoverSunState: ReturnType<typeof SunState.create> | null = null;
        let hoverSunPoint: AnalyzerPoint | null = null;
        let pendingHoverSunPoint: AnalyzerPoint | null = null;
        let hoverSunFrameHandle: number | null = null;
        // A lifted finger leaves no pointer to end the preview, and browsers
        // still send mouse events for it.
        let touchHoverEnded = false;
        const clearHoverSunPreview = () => {
            if (hoverSunFrameHandle !== null) window.cancelAnimationFrame(hoverSunFrameHandle);
            hoverSunFrameHandle = null;
            pendingHoverSunPoint = null;
            hoverSunPoint = null;
            hoverSunState = null;
        };
        const renderSun = (
            state: SunStateSnapshot,
            contextLabel = selectedCoordinateIndex < 0 ? 'Trailhead' : 'Selected point',
            preview = false,
        ) => {
            const recorded = state.timeSource === 'Recorded at selected GPX point';
            sunCalculator?.render({
                ...state, contextLabel, preview,
                noReadings: state.availability === 'prompt'
                    && !metrics.routePoints?.some(point => selectedPointForSun(point).timeState === 'valid'),
                dateSource: state.dateSource === 'GPX point' && contextLabel !== 'Selected point'
                    ? `GPX ${contextLabel.toLowerCase()}` : state.dateSource,
                timeSource: recorded && contextLabel !== 'Selected point'
                    ? `Recorded at ${contextLabel.toLowerCase()}` : state.timeSource,
            });
        };
        const setSunBearing = (bearing: number | null) => {
            const nextBearing = typeof bearing === 'number' && Number.isFinite(bearing) ? bearing : 0;
            const selectedState = sunState.setMapBearing(nextBearing);
            const visibleState = hoverSunState
                ? hoverSunState.setMapBearing(nextBearing)
                : selectedState;
            sunCalculator?.setMapBearing(visibleState);
        };
        const resetSun = (message?: string) => {
            clearHoverSunPreview();
            sunState.resetSubject();
            sunCalculator?.setUnavailable(message || 'Sun position is unavailable.');
        };
        const showDefaultSun = () => {
            clearHoverSunPreview();
            const mapBearing = sunState.get().mapBearing;
            sunState.resetSubject();
            sunState.setMapBearing(mapBearing);
            const point = metrics.routePoints?.find(isCoordinatePoint);
            if (point) renderSun(sunState.selectRoutePoint(
                selectedPointForSun(point), ascentDate, mountainZone
            ), 'Trailhead');
            else sunCalculator?.setPrompt(SUN_SELECTION_PROMPT);
        };
        const selectedPointForSun = (point: AnalyzerPoint) => metrics.timeQuality?.reason === 'not-progressing'
            ? { ...point, timeState: 'suspect' as const }
            : withClockReading(point);
        const applyHoverSunPreview = () => {
            hoverSunFrameHandle = null;
            const point = pendingHoverSunPoint;
            pendingHoverSunPoint = null;
            if (!point) return;
            // The selection already shows this point, with any chosen time.
            if (point === chartData[selectedCoordinateIndex] && sunState.get().subject) {
                if (!hoverSunState) return;
                clearHoverSunPreview();
                renderSun(sunState.get());
                return;
            }

            const preview = SunState.create();
            preview.setMapBearing(sunState.get().mapBearing);
            let previewState = preview.selectRoutePoint(
                selectedPointForSun(point), ascentDate, mountainZone
            );
            const selectedMinute = sunState.get().minute;
            if (point.timeState !== 'valid' && Number.isInteger(selectedMinute)) {
                previewState = preview.setPreviewMinute(selectedMinute);
            }
            hoverSunPoint = point;
            hoverSunState = preview;
            renderSun(previewState, 'Hovered point', !touchHoverEnded);
        };
        const previewSunPoint = (point: AnalyzerPoint) => {
            if (point === hoverSunPoint && hoverSunState) return;
            pendingHoverSunPoint = point;
            if (hoverSunFrameHandle === null) {
                hoverSunFrameHandle = window.requestAnimationFrame(applyHoverSunPreview);
            }
        };
        const selectSunPoint = (point: AnalyzerPoint) => renderSun(sunState.selectRoutePoint(
            selectedPointForSun(point), ascentDate, mountainZone
        ));
        sunCalculator = SunCalculator.create({
            mount: container,
            mode: 'gpx',
            onMinuteChange: minute => renderSun(sunState.setPreviewMinute(minute)),
        });
        if (sunCalculator) sunCalculator.element.hidden = !BPB.get().showSunMoon;
        const fullScreenMapLink = Array.from(document.querySelectorAll('a')).find(a => (a.textContent || '').includes('Full Screen Map'));
        if (fullScreenMapLink) {
            fullScreenMapLink.before(container);
            if (mapViewport?.parentNode === fullScreenMapLink.parentNode) {
                const mapDetailsNodes: ChildNode[] = [];
                for (let node = mapViewport.nextSibling; node && node !== fullScreenMapLink;
                    node = node.nextSibling) {
                    if (node !== container && node !== gpxLink) mapDetailsNodes.push(node);
                }
                // Peakbagger follows its inline map iframe with one or more
                // <br> spacers. The wrapper and resize rail now own that
                // separation, so retaining the legacy breaks creates a large
                // empty band between the map and its own legend.
                while (mapDetailsNodes.length) {
                    const first = mapDetailsNodes[0];
                    const redundantSpacer = first.nodeName === 'BR'
                        || (first.nodeType === Node.TEXT_NODE && !(first.textContent || '').trim());
                    if (!redundantSpacer) break;
                    mapDetailsNodes.shift();
                    first.remove();
                }
                routeExplorer = document.createElement('div');
                routeExplorer.id = 'bpb-route-explorer';
                routeExplorer.setAttribute('role', 'region');
                routeExplorer.setAttribute('aria-label', 'Route explorer');
                mapColumn = document.createElement('div');
                mapColumn.className = 'bpb-route-explorer__map-column';
                const mapDetails = document.createElement('div');
                mapDetails.className = 'bpb-route-explorer__map-details';
                mapViewport.before(routeExplorer);
                routeExplorer.append(mapColumn, container);
                mapColumn.append(mapViewport, mapDetails);
                mapDetails.append(...mapDetailsNodes, fullScreenMapLink);
                syncRouteExplorerLayout = () => {
                    const mapRect = mapColumn?.getBoundingClientRect();
                    const analysisRect = container.getBoundingClientRect();
                    if (!mapRect || !analysisRect || !routeExplorer) return;
                    const sideBySide = mapRect.right <= analysisRect.left + 1;
                    routeExplorer.dataset.layout = sideBySide ? 'side' : 'stacked';
                };
                scheduleMapInvalidate();
            }
        } else gpxLink.after(container);

        // One theming system for the whole surface: the panel and the floating
        // 3D toggle now take the same data-theme attribute, and the panel's
        // stylesheet reassigns its tokens under it. This used to paint eight
        // elements with inline styles from a JS palette while the toggle beside
        // it was themed by CSS.
        const panelPalette = () => CHART_PALETTES[effectiveTheme(BPB.get().theme)];
        const applyPanelTheme = () => {
            const theme = effectiveTheme(BPB.get().theme);
            container.dataset.theme = theme;
            terrainButton.dataset.theme = theme;
            sunCalculator?.setTheme(theme);
        };
        applyPanelTheme();

        // 2. Formatting Helpers
        // Clock times and day boundaries use the climb's local time, not the
        // viewer's. The track's starting coordinate resolves to an IANA zone
        // via the offline time zone borders loaded before this script, so
        // Intl applies the political zone and DST rules for the trip's date.
        // If the resolver or formatter throws, the offset falls back to solar time
        // rounded to the whole hour from the start longitude, and the stats
        // bar labels that estimate. GPX timestamps are UTC; the fallback
        // shifts the epoch and formats in UTC to get the same wall clock.
        // See docs/mountain-local-time.md.
        let mountainZone: MountainZone | null = null;
        // Metrics and chart positions keep the recorded instants. Only the
        // reader's choice shifts the instants that leave them: clock text, day
        // boundaries, Sun & Moon, and the weather cursor.
        let localClock: LocalClockReading | null = null;
        let readAsLocal = false;
        const clockMs = (ms: number) => readAsLocal && localClock ? ms + localClock.shiftMs : ms;
        const withClockReading = (point: AnalyzerPoint): AnalyzerPoint => readAsLocal && localClock && point.timeState === 'valid'
            ? { ...point, ms: clockMs(point.ms) }
            : point;
        const mountainZoneLabel = (referenceMs: number) => MountainTime.zoneLabel(mountainZone, clockMs(referenceMs));
        const fmtTime = (ms: number) => ms > 0 ? `${Math.floor(ms / 3600000)}h ${Math.floor((ms % 3600000) / 60000)}m` : '0m';
        // The camping-spot scan asks for the day of every track point, and
        // Intl formatting per point is too slow for full-resolution tracks.
        // Memoize per UTC minute: modern IANA offsets are whole minutes, so a
        // minute bucket never straddles the mountain's local midnight.
        const mountainDayCache = new Map<number, number | null>();
        const mountainDayNumber = (recordedMs: number): number | null => {
            const ms = clockMs(recordedMs);
            const key = Math.floor(ms / 60000);
            let dayNumber = mountainDayCache.get(key);
            if (dayNumber === undefined) {
                dayNumber = MountainTime.localDayNumber(mountainZone, ms);
                mountainDayCache.set(key, dayNumber);
            }
            return dayNumber;
        };
        const getRelativeDay = (ms: number, startMsValue: number): number =>
            (mountainDayNumber(ms) ?? 0) - (mountainDayNumber(startMsValue) ?? 0) + 1;
        const formatTimeStr = (ms: number, startMsValue: number, isMultiDay: boolean): string => {
            const timeStr = MountainTime.formatClock(mountainZone, clockMs(ms)) || '';
            if (isMultiDay) {
                return `Day ${getRelativeDay(ms, startMsValue)} ${timeStr}`;
            }
            return timeStr;
        };

        // 3. Centralized unit setting ('auto' detects from the page).
        unitSelect.value = unitPreference(BPB.get());
        const syncRouteStyleControls = () => {
            const style = resolveMapRouteStyle(BPB.get());
            routeColorControl.input.value = style.color;
            routeCasingColorControl.input.value = style.casingColor;
        };
        syncRouteStyleControls();

        // Processing Arrays & Core Metrics
        let chartInstance: ChartInstance | null = null;
        let chartData: AnalyzerPoint[] = [];
        let timeChartData: AnalyzerPoint[] = [];
        let lastChartPointBudget = 0;
        let chartResizeObserver: ResizeObserver | null = null;
        let chartResizeFrame: number | null = null;
        let chartMode: ChartMode = 'elevation';
        let hasTimeSeries = false;
        let selectedCoordinateIndex = -1;
        let selectedCoordinateExcluded = false;
        let selectedCoordinateSeries: ChartSeries = 'distance';
        let selectedChartValues: (point: AnalyzerPoint) => string[] = () => [];
        let coordinateFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
        let metrics: AnalyzerMetricsState = { distanceM: 0, gainM: 0, rawDistanceM: 0, rawGainM: 0 };
        let segmentDiagnostics: GpxSegmentDiagnostics<ParsedQualityTrackPoint> | null = null;
        let analysisViews: { source: AnalyzerMetrics; interpreted: AnalyzerMetrics } | null = null;
        let sourceView = false;
        let totalMs = 0, hasTime = false;
        let startMs = 0, endMs = 0, summitMs = 0;
        let campingSpots: { day: number; lat: number; lon: number }[] = [];
        let mapRouteSegments: [number, number][][] = [];
        let hoverMarker: LeafletCircleMarker | null = null;
        const timeCursor = createGpxTimeCursorPublisher(window);

        const isCoordinatePoint = (point: AnalyzerPoint | null | undefined): point is AnalyzerPoint =>
            Boolean(point && Number.isFinite(point.lat) && Number.isFinite(point.lon));
        const coordinateText = (point: AnalyzerPoint) => `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
        const chartDatasetVisible = (chart: ChartInstance | null, index: number): boolean =>
            typeof chart?.isDatasetVisible === 'function'
                ? chart.isDatasetVisible(index)
                : chart?.data?.datasets?.[index]?.hidden !== true;
        const coordinatePointsFor = (series: ChartSeries): AnalyzerPoint[] =>
            (series === 'time' && hasTimeSeries ? timeChartData : chartData).filter(isCoordinatePoint);
        const chartDescription = () => chartMode === 'elevation'
            ? 'elevation chart'
            : chartMode === 'progress' ? 'route progress chart' : 'route position chart';
        const defaultCoordinateSeries = (): ChartSeries => {
            if (!hasTimeSeries) return chartMode === 'progress' ? 'time' : 'distance';
            if (chartInstance && Array.isArray(chartInstance.data?.datasets)
                && typeof chartInstance.isDatasetVisible === 'function') {
                const activeChart = chartInstance;
                const visibleSeries = chartInstance.data.datasets
                    .map((dataset, index) => chartDatasetVisible(activeChart, index)
                        ? dataset._bpbSeries
                        : null)
                    .filter((series): series is ChartSeries => series !== null);
                if (visibleSeries.length === 1) return visibleSeries[0];
            }
            return resolveChartSeries(BPB.get()) === 'time' ? 'time' : 'distance';
        };
        const clearCoordinateFeedbackTimer = () => {
            if (coordinateFeedbackTimer !== null) {
                clearTimeout(coordinateFeedbackTimer);
                coordinateFeedbackTimer = null;
            }
        };
        const setCoordinateStatus = (text: string, state = '') => {
            hintText.textContent = text;
            if (state) hintText.dataset.state = state;
            else delete hintText.dataset.state;
        };
        const selectedCoordinateAnnouncement = () => {
            const point = chartData[selectedCoordinateIndex];
            if (!isCoordinatePoint(point)) return COORDINATE_HINT;
            const selectable = coordinatePointsFor(selectedCoordinateSeries);
            const position = selectable.indexOf(point);
            const values = selectedChartValues(point);
            return `Selected point ${position + 1} of ${selectable.length}: ${coordinateText(point)}`
                + (values.length ? `. ${values.join('. ')}` : '');
        };
        const syncCoordinateSelection = ({ unavailable = false } = {}) => {
            const selectedPoint = chartData[selectedCoordinateIndex];
            const hasSelection = isCoordinatePoint(selectedPoint);
            timeCursor.select(hasSelection ? withClockReading(selectedPoint) : null, metrics.timeQuality);
            copyCoordinatesButton.disabled = !hasSelection;
            if (!hasSelection) {
                selectedCoordinateIndex = -1;
                selectedCoordinateSeries = defaultCoordinateSeries();
                coordinateFallback.hidden = true;
                coordinateFallback.value = '';
                setCoordinateStatus(unavailable
                    ? 'No chart point with coordinates is available.'
                    : selectedCoordinateExcluded
                        ? 'The selected point is excluded in this view. Select another chart point.'
                        : COORDINATE_HINT);
                if (unavailable) resetSun('No selected track point is available.');
                else showDefaultSun();
            }
            if (hasSelection && !hintText.dataset.state) setCoordinateStatus(selectedCoordinateAnnouncement());
            canvas.setAttribute('aria-label', hasSelection
                ? `Interactive ${chartDescription()}. ${selectedCoordinateAnnouncement()}. Use Left and Right Arrow keys to move.`
                : `Interactive ${chartDescription()}. Use Left and Right Arrow keys to select a point.`);
        };
        const restoreSelectedSun = () => {
            clearHoverSunPreview();
            timeCursor.hover(null);
            if (sunState.get().subject) renderSun(sunState.get());
            else showDefaultSun();
        };
        const selectCoordinateIndex = (index: number, series: ChartSeries = 'distance') => {
            const point = chartData[index];
            if (!isCoordinatePoint(point)) return false;
            clearHoverSunPreview();
            clearCoordinateFeedbackTimer();
            selectedCoordinateIndex = index;
            selectedCoordinateExcluded = false;
            selectedCoordinateSeries = series === 'time' && hasTimeSeries ? 'time' : 'distance';
            coordinateFallback.hidden = true;
            coordinateFallback.value = '';
            copyCoordinatesButton.disabled = false;
            setCoordinateStatus(selectedCoordinateAnnouncement());
            canvas.setAttribute(
                'aria-label',
                `Interactive ${chartDescription()}. ${selectedCoordinateAnnouncement()}. Use Left and Right Arrow keys to move.`
            );
            if (chartInstance) chartInstance.update('none');
            renderRouteHighlight(point, selectedCoordinateSeries);
            selectSunPoint(point);
            timeCursor.select(withClockReading(point), metrics.timeQuality);
            return true;
        };
        const selectCoordinateFromEvent = (event: MouseEvent) => {
            if (!chartInstance || typeof chartInstance.getElementsAtEventForMode !== 'function') return false;
            const activeElements = chartInstance.getElementsAtEventForMode(
                event,
                'nearest',
                { intersect: false, axis: 'xy' },
                true
            );
            for (const active of activeElements) {
                const dataset = chartInstance.data.datasets[active.datasetIndex];
                const point = dataset?.data[active.index]?._raw;
                const index = point ? chartData.indexOf(point) : -1;
                const series: ChartSeries = dataset?._bpbSeries || 'distance';
                if (index >= 0 && selectCoordinateIndex(index, series)) return true;
            }
            return false;
        };
        const showCopyFallback = (text: string) => {
            coordinateFallback.value = text;
            coordinateFallback.hidden = false;
            coordinateFallback.focus();
            coordinateFallback.select();
            setCoordinateStatus('Copy unavailable. The coordinates are selected; press Ctrl/Cmd+C.', 'error');
        };
        const copySelectedCoordinate = async () => {
            const point = chartData[selectedCoordinateIndex];
            if (!isCoordinatePoint(point)) {
                syncCoordinateSelection({ unavailable: coordinatePointsFor(defaultCoordinateSeries()).length === 0 });
                return;
            }
            clearCoordinateFeedbackTimer();
            const text = coordinateText(point);
            try {
                if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
                    throw new Error('Clipboard API unavailable');
                }
                await navigator.clipboard.writeText(text);
                coordinateFallback.hidden = true;
                setCoordinateStatus(`Copied: ${text}`, 'success');
                coordinateFeedbackTimer = setTimeout(() => {
                    coordinateFeedbackTimer = null;
                    setCoordinateStatus(selectedCoordinateAnnouncement());
                }, 2500);
            } catch {
                showCopyFallback(text);
            }
        };

        canvas.addEventListener('click', selectCoordinateFromEvent);
        canvas.addEventListener('dblclick', event => {
            if (selectCoordinateFromEvent(event) || selectedCoordinateIndex >= 0) {
                void copySelectedCoordinate();
            }
        });
        canvas.addEventListener('keydown', event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const series = selectedCoordinateIndex >= 0
                ? selectedCoordinateSeries
                : defaultCoordinateSeries();
            const selectable = coordinatePointsFor(series);
            if (!selectable.length) {
                syncCoordinateSelection({ unavailable: true });
                return;
            }
            const currentPoint = chartData[selectedCoordinateIndex];
            const currentPosition = selectable.indexOf(currentPoint);
            const nextPosition = currentPosition < 0
                ? (event.key === 'ArrowRight' ? 0 : selectable.length - 1)
                : Math.max(0, Math.min(
                    selectable.length - 1,
                    currentPosition + (event.key === 'ArrowRight' ? 1 : -1)
                ));
            selectCoordinateIndex(chartData.indexOf(selectable[nextPosition]), series);
        });
        copyCoordinatesButton.addEventListener('click', () => {
            void copySelectedCoordinate();
        });

        let terrainConsentPending = false;
        let terrainCompass: TerrainCompassControl | null = null;

        const nativeLeafletMap = () => {
            try {
                const mapIframe = currentMapIframe();
                return (mapIframe?.contentWindow as MasterMapWindow | null)?.mapsPlaceholder ?? null;
            } catch {
                return null;
            }
        };

        // Use one anchor in both renderers. The CSS reserves the terrain control
        // column; native attribution can raise it without a mode-dependent jump.
        const TERRAIN_TOGGLE_GAP = 8;
        const measureNative2dZoomTop = () => {
            try {
                const mapIframe = currentMapIframe();
                if (!mapViewport || !mapIframe) return null;
                const doc = mapIframe.contentWindow && mapIframe.contentWindow.document;
                const zoom = doc && doc.querySelector('.leaflet-control-zoom');
                const zoomRect = zoom && zoom.getBoundingClientRect();
                if (!zoomRect || !(zoomRect.height > 0)) return null;
                const iframeRect = mapIframe.getBoundingClientRect();
                const viewportRect = mapViewport.getBoundingClientRect();
                return viewportRect.bottom - (iframeRect.top + zoomRect.top);
            } catch {
                return null;
            }
        };
        // Re-anchor as soon as Leaflet builds the zoom control in a reloading frame.
        const zoomAnchor = createNativeZoomFollow({
            measure: () => measureNative2dZoomTop(),
            frame: () => currentMapIframe(),
            onFound: () => terrainCoordinator?.position(),
        });
        const positionTerrainToggle = () => {
            const bottom = measureNative2dZoomTop();
            if (bottom == null) zoomAnchor.follow();
            terrainButton.style.bottom = bottom != null && bottom > 0
                ? `max(var(--bpb-terrain-toggle-bottom), ${Math.round(bottom + TERRAIN_TOGGLE_GAP)}px)` : '';
            if (terrainCompass) terrainCompass.position();
        };

        const postTerrain = (type: string, detail: Record<string, unknown> = {}) => window.postMessage({
            __bpbTerrain: true,
            dir: 'toCS',
            type,
            ...detail
        }, location.origin);

        const attachMapControls = () => {
            mapViewport = viewport.element;
            if (!mapViewport) return;
            if (terrainButton.parentElement !== mapViewport) mapViewport.append(terrainButton);
            if (!terrainCompass) terrainCompass = TerrainCompass.create({
                container: mapViewport,
                toggle: terrainButton,
                onReset: () => postTerrain('resetNorth')
            });
        };
        attachMapControls();

        const showTerrainMessage = (text: string, tone: 'info' | 'error' = 'info') => {
            if (!text) {
                terrainMessage.style.display = 'none';
                terrainMessage.textContent = '';
                return;
            }
            const dark = effectiveTheme(BPB.get().theme) === 'dark';
            const error = tone === 'error';
            Object.assign(terrainMessage.style, {
                display: 'block',
                color: dark ? '#f1eee7' : '#222222',
                background: error ? (dark ? '#43282a' : '#fff0f0') : (dark ? '#213546' : '#eef4fa'),
                border: `1px solid ${error ? (dark ? '#885359' : '#dfb6b6') : (dark ? '#3e617a' : '#b8c7d9')}`
            });
            terrainMessage.textContent = text;
        };

        // A rejected write from an inline control (unit dropdown, route colour)
        // rolls the control back; this is the panel's only status region, so it
        // is where the reason belongs.
        BPB.onWriteFailed(message => showTerrainMessage(message, 'error'));

        const restoreNativeMap = () => {
            const mapIframe = currentMapIframe();
            if (!mapIframe) return;
            mapIframe.style.visibility = 'visible';
            mapIframe.removeAttribute('aria-hidden');
            scheduleMapInvalidate();
            queueMicrotask(() => restoreSelectedRouteHighlight());
        };

        const buildTerrainInit = (): Record<string, unknown> | null => {
            const mapIframe = currentMapIframe();
            if (!mapViewport || !mapIframe || !mapRouteSegments.length) return null;
            return {
                routeSegments: mapRouteSegments,
                routeStyle: resolveMapRouteStyle(BPB.get()),
                theme: effectiveTheme(BPB.get().theme),
                basemap: getTerrainBasemap(),
                basemaps: enumerateTerrainBasemaps(),
                pickerWidth: overlay.nativePickerWidth(),
                cacheLimitMb: resolveTerrainCacheLimitMb(BPB.get())
            };
        };

        const coordinator = TerrainCoordinator.create({
            toggle: terrainButton,
            compass: terrainCompass,
            isEnabled: () => BPB.get().enable3dMap === true,
            idleUi: () => {
                const hasRoute = mapRouteSegments.length > 0;
                return {
                    disabled: !hasRoute,
                    title: hasRoute ? 'View this route on 3D terrain' : 'Available after the GPX route loads',
                    ariaLabel: hasRoute ? 'Show 3D terrain' : '3D terrain available after the route loads'
                };
            },
            buildInit: buildTerrainInit,
            nativeMap: nativeLeafletMap,
            inheritNativeCamera: () => sourceView || !segmentDiagnostics?.excludedSegmentCount,
            hideNativeMap: () => {
                const mapIframe = currentMapIframe();
                if (!mapIframe) return;
                mapIframe.style.visibility = 'hidden';
                mapIframe.setAttribute('aria-hidden', 'true');
                queueMicrotask(() => restoreSelectedRouteHighlight());
            },
            restoreNativeMap,
            post: postTerrain,
            requestConsent: () => {
                if (terrainConsentPending || !mapRouteSegments.length) return;
                terrainConsentPending = true;
                postTerrain('requestConsent');
            },
            // The toggle's spinner is the loading cue. Reserve the panel message
            // for actionable errors and the drape-unsupported notice.
            clearFailure: () => showTerrainMessage(''),
            showFailure: reason => showTerrainMessage(TerrainFailure.message(reason), 'error'),
            onView: setSunBearing,
            theme: () => effectiveTheme(BPB.get().theme),
            position: positionTerrainToggle
        });
        terrainCoordinator = coordinator;

        const syncTerrainAvailability = (settings: PageSettingsValues) => {
            const enabled = settings.enable3dMap === true;
            if (!enabled) {
                if (coordinator.isOpen()) coordinator.stop();
                else showTerrainMessage('');
            }
            coordinator.update();
            if (enabled && terrainConsentPending && coordinator.isIdle()) {
                terrainConsentPending = false;
                coordinator.start();
            }
        };

        const peaksResponder = peakMarkers.createTerrainResponder({
            getIframeSrc: () => currentMapIframe()?.src || null,
            post: postTerrain,
        });

        window.addEventListener('message', event => {
            if (event.source !== window || event.origin !== location.origin) return;
            const data = event.data as TerrainPageMessage | null | undefined;
            if (!data || data.__bpbTerrain !== true || data.dir !== 'toPage') return;

            if (data.type === 'consentResult' && terrainConsentPending) {
                terrainConsentPending = false;
                if (data.enabled === true) coordinator.start(true);
            } else if (data.type === 'peaksRequest' && !coordinator.isIdle()) {
                peaksResponder.answer(data);
            } else coordinator.handleMessage(data);
        });

        syncTerrainAvailability(BPB.get());

        // The isolated MasterMap bridge owns the picker. This overlay only
        // follows Leaflet replacements to keep the route and hover marker.
        const overlay = MapOverlay.create({
            frameLifecycle,
            getSettings: () => BPB.get(),
            getRouteSegments: () => mapRouteSegments,
            routeStyleFor: resolveMapRouteStyle,
            terrainBasemap,
            // The chart's hover marker belongs to a map that no longer exists.
            onFrameReload: () => {
                hoverMarker = null;
                queueMicrotask(() => restoreSelectedRouteHighlight());
            },
        });
        const removeRouteOverlay = overlay.removeRouteOverlay;
        const scheduleRouteOverlay = overlay.scheduleRouteOverlay;
        const ensureRouteOverlay = overlay.ensureRouteOverlay;
        const getTerrainBasemap = overlay.getTerrainBasemap;
        const enumerateTerrainBasemaps = overlay.enumerateTerrainBasemaps;

        const resetFrameConsumers = ({ frame, previous, reason }: MapFrameChangeDetail) => {
            if (hoverMarker) {
                try {
                    if (typeof hoverMarker.remove === 'function') hoverMarker.remove();
                    else if (hoverMarker._map?.removeLayer) hoverMarker._map.removeLayer(hoverMarker);
                } catch { /* The old frame may already be gone. */ }
                hoverMarker = null;
            }
            peaksResponder.reset();
            if (reason === 'identity') {
                const selectedPoint = chartData[selectedCoordinateIndex];
                if (isCoordinatePoint(selectedPoint)) selectSunPoint(selectedPoint);
                else showDefaultSun();
                viewport.attach(frame);
                mapViewport = viewport.element;
                attachMapControls();
                if (previous && previous !== frame) {
                    previous.style.visibility = '';
                    previous.removeAttribute('aria-hidden');
                }
            }
            overlay.handleFrameChange();
            if (frame) {
                if (coordinator.isActive()) {
                    frame.style.visibility = 'hidden';
                    frame.setAttribute('aria-hidden', 'true');
                } else {
                    frame.style.visibility = 'visible';
                    frame.removeAttribute('aria-hidden');
                }
            }
            scheduleMapInvalidate();
            coordinator.position();
        };
        frameLifecycle.subscribe(resetFrameConsumers);
        frameLifecycle.start();
        PageLifecycle.create({
            onSuspend: () => {
                zoomAnchor.stop();
                clearCoordinateFeedbackTimer();
                if (hoverSunState) restoreSelectedSun();
                else clearHoverSunPreview();
                timeCursor.suspend();
                // A loading frame owns a deadline that cannot advance while
                // the document is frozen. Discard that transient attempt; an
                // already-active 3D surface remains intact in the cached DOM.
                if (coordinator.isOpen() && !coordinator.isActive()) {
                    coordinator.reset();
                }
            },
            onResume: () => {
                timeCursor.resume();
                BPB.refresh();
                const frame = frameLifecycle.refresh();
                if (frame) viewport.attach(frame);
                scheduleRouteOverlay();
                scheduleMapInvalidate();
                coordinator.update();
                coordinator.position();
            },
            onDispose: () => {
                zoomAnchor.stop();
                timeCursor.dispose();
                clearCoordinateFeedbackTimer();
                clearHoverSunPreview();
                if (coordinator.isOpen()) coordinator.reset();
                sunState.resetSubject();
                sunCalculator?.dispose();
                sunCalculator = null;
                BPB.dispose();
                overlay.dispose();
                frameLifecycle.dispose();
                viewport.dispose();
                if (chartResizeObserver) chartResizeObserver.disconnect();
                if (chartResizeFrame !== null) cancelAnimationFrame(chartResizeFrame);
                if (chartInstance) chartInstance.destroy();
            },
        });

        // Chart.js runs `onHover` only while the pointer is inside the plot
        // rectangle. On exit, restore the point the user deliberately selected
        // (if any) instead of letting a transient hover replace it. The boundary
        // is the canvas rather than the plot rectangle so Chart.js can retain
        // its own tooltip while the pointer crosses the axis gutter and legend.
        let routeHighlightShown = false;
        const renderRouteHighlight = (point: AnalyzerPoint | null | undefined, series: ChartSeries = 'distance') => {
            const highlightedPoint = isCoordinatePoint(point) ? point : null;
            if (!highlightedPoint && !routeHighlightShown) return;
            routeHighlightShown = highlightedPoint !== null;
            const fillColor = series === 'time' ? '#0055FF' : '#FF0000';
            const hoverFrame = currentMapIframe();
            const iframeWin = hoverFrame ? (hoverFrame.contentWindow as MasterMapWindow | null) : null;

            if (coordinator.isActive()) {
                postTerrain('highlight', {
                    coordinates: highlightedPoint ? [highlightedPoint.lon, highlightedPoint.lat] : null,
                    series
                });
            }

            if (highlightedPoint && !coordinator.isActive()
                && iframeWin && iframeWin.mapsPlaceholder && iframeWin.L) {
                ensureRouteOverlay();
                const L = iframeWin.L;
                const map = iframeWin.mapsPlaceholder;

                // Recreate marker if it doesn't match the current map instance (e.g. iframe reloaded)
                if (hoverMarker) {
                    try {
                        if (hoverMarker._map !== map) hoverMarker = null;
                    } catch {
                        hoverMarker = null;
                    }
                }

                if (!hoverMarker) {
                    hoverMarker = L.circleMarker([highlightedPoint.lat, highlightedPoint.lon], {
                        radius: 9,
                        color: '#FFFFFF',
                        fillColor,
                        fillOpacity: 1,
                        opacity: 1,
                        weight: 2
                    }).addTo(map);
                } else {
                    hoverMarker.setLatLng([highlightedPoint.lat, highlightedPoint.lon]);
                    hoverMarker.setStyle({ color: '#FFFFFF', fillColor, opacity: 1, fillOpacity: 1 });
                }
            } else if (hoverMarker) {
                hoverMarker.setStyle({ opacity: 0, fillOpacity: 0 });
            }
        };
        const restoreSelectedRouteHighlight = () => renderRouteHighlight(
            chartData[selectedCoordinateIndex],
            selectedCoordinateSeries
        );
        canvas.addEventListener('mouseleave', () => {
            restoreSelectedRouteHighlight();
            restoreSelectedSun();
        });
        // After a drag the chart keeps its last point, and so does the open card.
        // The closed card's row goes back to sunrise and sunset.
        const endTouchHover = () => {
            touchHoverEnded = true;
            if (hoverSunState) renderSun(hoverSunState.get(), 'Hovered point');
        };
        canvas.addEventListener('touchstart', () => { touchHoverEnded = false; }, { passive: true });
        canvas.addEventListener('touchend', endTouchHover);
        canvas.addEventListener('touchcancel', endTouchHover);
        canvas.addEventListener('pointermove', event => {
            if (event.pointerType !== 'touch') touchHoverEnded = false;
        });

        const clockShiftedText = [subStats, coordinateControls];
        const syncClockNotice = () => {
            clockNotice.hidden = !localClock;
            recordedClock.button.setAttribute('aria-pressed', String(!readAsLocal));
            localClockOption.button.setAttribute('aria-pressed', String(readAsLocal));
            if (!localClock) return;
            recordedClock.time.textContent = MountainTime.formatClock(mountainZone, startMs);
            localClockOption.time.textContent = MountainTime.formatClock(mountainZone, startMs + localClock.shiftMs);
        };
        const renderUnavailable = (message: string, { retryable = false } = {}) => {
            timeCursor.select(null);
            clearCoordinateFeedbackTimer();
            if (chartInstance) {
                chartInstance.destroy();
                chartInstance = null;
            }
            renderRouteHighlight(null);
            mapRouteSegments = [];
            removeRouteOverlay();
            coordinator.reset();
            resetSun('Sun position is unavailable.');

            chartData = [];
            timeChartData = [];
            hasTimeSeries = false;
            selectedCoordinateIndex = -1;
            selectedCoordinateExcluded = false;
            selectedCoordinateSeries = 'distance';
            selectedChartValues = () => [];
            metrics = { distanceM: 0, gainM: 0, rawDistanceM: 0, rawGainM: 0 };
            totalMs = 0;
            hasTime = false;
            startMs = 0;
            endMs = 0;
            summitMs = 0;
            campingSpots = [];
            mountainZone = null;
            mountainDayCache.clear();
            localClock = null;
            readAsLocal = false;
            syncClockNotice();

            coordinateFallback.hidden = true;
            coordinateFallback.value = '';
            copyCoordinatesButton.disabled = true;
            setCoordinateStatus('');
            controlsContainer.hidden = true;
            coordinateControls.hidden = true;
            chartLegend.hidden = true;
            chartLegend.replaceChildren();
            canvasContainer.hidden = true;
            canvas.tabIndex = -1;
            canvas.removeAttribute('role');
            canvas.removeAttribute('aria-label');
            canvas.removeAttribute('aria-describedby');
            canvas.removeAttribute('aria-keyshortcuts');
            subStats.replaceChildren();
            segmentDetails.hidden = true;
            segmentDetailsButton.setAttribute('aria-expanded', 'false');
            segmentDiagnostics = null;
            analysisViews = null;
            sourceView = false;
            stats.dataset.state = 'error';
            stats.textContent = message;
            retryButton.hidden = !retryable;
            retryButton.disabled = false;
        };

        // 4. Chart & UI Renderer Engine
        const chartPointBudget = () => {
            const width = canvasContainer.getBoundingClientRect().width
                || container.getBoundingClientRect().width
                || 640;
            return Math.max(256, Math.min(1200, Math.ceil(width)));
        };
        const sampleChartData = (activeMetrics: AnalyzerMetrics, selectedPoint: AnalyzerPoint | null | undefined) => {
            const budget = chartPointBudget();
            lastChartPointBudget = budget;

            if (chartMode === 'elevation') {
                const requiredAdjusted: AnalyzerAdjustedPoint[] = selectedPoint && 'eleM' in selectedPoint
                    ? [selectedPoint]
                    : [];
                const distanceSource = activeMetrics.points;
                const timeSource = hasTime
                    ? activeMetrics.points.filter(point => point.timeState === 'valid')
                        .sort((a, b) => a.ms - b.ms)
                    : [];
                const distanceBudget = timeSource.length ? Math.ceil(budget / 2) : budget;
                const timeBudget = timeSource.length ? Math.floor(budget / 2) : 0;
                const included = new Set<AnalyzerPoint>(GpxMetrics.sampleChartPoints(distanceSource, distanceBudget, {
                    groupProperty: 'coordinateGroup',
                    valueProperty: 'eleM',
                    required: requiredAdjusted,
                }));
                GpxMetrics.sampleChartPoints(timeSource, timeBudget, {
                    groupProperty: 'timeCoordinateGroup',
                    valueProperty: 'eleM',
                    required: requiredAdjusted,
                }).forEach(point => included.add(point));
                chartData = distanceSource.filter(point => included.has(point));
                timeChartData = timeSource.filter(point => included.has(point));
            } else if (chartMode === 'progress') {
                const requiredRoute: AnalyzerRoutePoint[] = selectedPoint && !('eleM' in selectedPoint)
                    ? [selectedPoint]
                    : [];
                timeChartData = GpxMetrics.sampleChartPoints(activeMetrics.timePoints, budget, {
                    groupProperty: 'timeCoordinateGroup',
                    valueProperty: 'distM',
                    required: requiredRoute,
                });
                const included = new Set(timeChartData);
                chartData = activeMetrics.routePoints.filter(point => included.has(point));
            } else {
                const requiredRoute: AnalyzerRoutePoint[] = selectedPoint && !('eleM' in selectedPoint)
                    ? [selectedPoint]
                    : [];
                chartData = GpxMetrics.sampleChartPoints(activeMetrics.routePoints, budget, {
                    groupProperty: 'coordinateGroup',
                    valueProperty: 'distM',
                    required: requiredRoute,
                });
                timeChartData = [];
            }
            hasTimeSeries = chartMode === 'progress'
                ? timeChartData.length >= 2
                : hasTime && timeChartData.length >= 2;
        };

        const renderData = ({
            resetSeriesVisibility = false,
            selectedPoint: retainedSelection = chartData[selectedCoordinateIndex],
        }: { resetSeriesVisibility?: boolean; selectedPoint?: AnalyzerPoint | null } = {}) => {
            if (!metrics.routePoints) return;
            for (const element of clockShiftedText) element.style.minHeight = '';
            const activeMetrics = metrics;
            const selectedBeforeRebuild = retainedSelection;
            const disclosureFocused = document.activeElement === segmentDetailsButton;
            const p = panelPalette();
            applyPanelTheme();
            controlsContainer.hidden = false;
            retryButton.hidden = true;
            delete stats.dataset.state;
            canvasContainer.hidden = false;
            canvasContainer.style.height = chartMode === 'route' ? '110px'
                : chartMode === 'progress' ? '260px' : '300px';
            // Measure after unhiding the canvas container so ResizeObserver
            // does not immediately trigger a redundant rebuild on first paint.
            sampleChartData(activeMetrics, selectedBeforeRebuild);
            selectedCoordinateIndex = selectedBeforeRebuild
                ? chartData.indexOf(selectedBeforeRebuild)
                : -1;
            clearHoverSunPreview();
            if (selectedBeforeRebuild) showDefaultSun();
            canvas.tabIndex = 0;
            canvas.setAttribute('role', 'application');
            canvas.setAttribute('aria-describedby', hintText.id);
            canvas.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight');
            coordinateControls.hidden = false;
            chartLegend.hidden = false;

            const metricDistance = resolveUnits(BPB.get(), 'distance') === 'metric';
            const metricElevation = resolveUnits(BPB.get(), 'elevation') === 'metric';
            const dMult = metricDistance ? 0.001 : 1 / METERS_PER_MILE, eMult = metricElevation ? 1 : FEET_PER_METER;
            const dUnit = metricDistance ? 'km' : 'miles', eUnit = metricElevation ? 'm' : 'ft';
            const formatDistanceM = (meters: number) => `${(meters * dMult).toFixed(2)} ${dUnit}`;
            const formatElevationM = (meters: number) => `${(meters * eMult).toFixed(0)} ${eUnit}`;
            const formatSignedDistanceDelta = (meters: number) => `${meters >= 0 ? '+' : '-'}${formatDistanceM(Math.abs(meters))}`;
            const formatSignedElevationDelta = (meters: number) => `${meters >= 0 ? '+' : '-'}${formatElevationM(Math.abs(meters))}`;
            const buildMetricNote = () => {
                const distDeltaM = activeMetrics.rawDistanceM - activeMetrics.distanceM;
                const gainDeltaM = activeMetrics.rawGainM - activeMetrics.gainM;
                const distWorthShowing = Math.abs(distDeltaM) >= Math.max(0.03 * Math.max(activeMetrics.distanceM, 1), 0.1 * METERS_PER_MILE);
                const gainWorthShowing = chartMode === 'elevation'
                    && Math.abs(gainDeltaM) >= Math.max(0.05 * Math.max(activeMetrics.gainM, 1), 100 / FEET_PER_METER);
                const parts: string[] = [];

                if (distWorthShowing) parts.push(`${formatSignedDistanceDelta(distDeltaM)} distance`);
                if (gainWorthShowing) parts.push(`${formatSignedElevationDelta(gainDeltaM)} gain`);

                if (parts.length) return `Adjusted GPX metrics (raw GPX ${parts.join(', ')})`;
                return chartMode === 'elevation' ? 'Adjusted GPX metrics' : '';
            };

            const isMultiDay = hasTime && (getRelativeDay(endMs, startMs) > 1);

            // Format Stats Bar
            // Built fresh each render, so these keep inline styles — but the
            // colors read the panel stylesheet's tokens rather than a JS
            // palette, so there is still only one place a theme value lives.
            const TONE = {
                sub: 'var(--bpb-gpx-sub)',
                muted: 'var(--bpb-gpx-muted)',
                faint: 'var(--bpb-gpx-faint)',
            };
            const subLine = (text: string, styles: Partial<CSSStyleDeclaration>) => {
                const line = document.createElement('div');
                Object.assign(line.style, styles);
                line.textContent = text;
                return line;
            };
            const qualityIssues = (quality: ElevationQuality | TimeQuality, type: string) => {
                const parts: string[] = [];
                if (quality.missingPoints) parts.push(`${quality.missingPoints} missing`);
                if (quality.invalidPoints) parts.push(`${quality.invalidPoints} malformed`);
                if ('suspectPoints' in quality && quality.suspectPoints) {
                    parts.push(`${quality.suspectPoints} outside the plausible ${type} range`);
                }
                return parts.join(', ');
            };
            const qualityPercent = (quality: ElevationQuality | TimeQuality) => Math.round(quality.coverage * 100);
            const qualityLines: string[] = [];
            if (activeMetrics.coordinateQuality.invalidPoints) {
                const count = activeMetrics.coordinateQuality.invalidPoints;
                qualityLines.push(`${count} track ${count === 1 ? 'point has' : 'points have'} invalid coordinates and ${count === 1 ? 'was' : 'were'} excluded.`);
            }
            if (activeMetrics.elevationQuality.status !== 'complete') {
                const quality = activeMetrics.elevationQuality;
                if (quality.validPoints) {
                    qualityLines.push(
                        `Elevation: ${quality.validPoints} of ${quality.totalPoints} route points (${qualityPercent(quality)}%); ${qualityIssues(quality, 'elevation')}. Gaps mark unavailable data.`
                    );
                } else {
                    const issues = qualityIssues(quality, 'elevation');
                    qualityLines.push(`Elevation data is unavailable in this GPX.${issues ? ` ${issues}.` : ''}`);
                }
            }
            if (activeMetrics.timeQuality.status !== 'complete') {
                const quality = activeMetrics.timeQuality;
                if (quality.status === 'partial') {
                    qualityLines.push(
                        `Time: ${quality.validPoints} of ${quality.totalPoints} route points (${qualityPercent(quality)}%); ${qualityIssues(quality, 'time')}. Gaps mark unavailable timestamps.`
                    );
                } else if (quality.reason === 'not-progressing') {
                    qualityLines.push('Time data is unavailable because the timestamps do not progress.');
                } else if (quality.reason === 'insufficient') {
                    qualityLines.push('Time data is unavailable because fewer than two distinct timestamps are usable.');
                } else {
                    const issues = qualityIssues(quality, 'time');
                    qualityLines.push(`Time data is unavailable in this GPX.${issues ? ` ${issues}.` : ''}`);
                }
            }

            let txt = chartMode === 'elevation'
                ? `Interactive Stats: ${formatDistanceM(activeMetrics.distanceM)} | ${formatElevationM(activeMetrics.gainM)} gain`
                : chartMode === 'progress'
                    ? `Route Progress: ${formatDistanceM(activeMetrics.distanceM)}`
                    : `Route: ${formatDistanceM(activeMetrics.distanceM)}`;
            const subLines: HTMLDivElement[] = [];
            const hasSegmentDetails = Boolean(
                segmentDiagnostics && (segmentDiagnostics.excludedSegmentCount || segmentDiagnostics.warningSegmentCount)
            );
            const metricNote = buildMetricNote() || (hasSegmentDetails ? 'Adjusted GPX metrics' : '');
            const sourcePointCount = segmentDiagnostics?.sourcePointCount ?? activeMetrics.coordinateQuality.totalPoints;
            const pointCountText = `${sourcePointCount.toLocaleString()} ${sourcePointCount === 1 ? 'point' : 'points'}`;
            if (metricNote) {
                const line = subLine('', { color: TONE.muted, fontSize: '0.95em' });
                line.className = 'bpb-gpx-metric-note';
                const note = document.createElement('span');
                note.className = 'bpb-gpx-metric-note-text';
                note.textContent = metricNote;
                note.title = metricNote;
                const count = document.createElement('span');
                count.className = 'bpb-gpx-point-count';
                count.textContent = ` · ${pointCountText}`;
                count.title = 'Track points in the source GPX';
                line.append(note, count);
                if (hasSegmentDetails && segmentDiagnostics) {
                    const excluded = segmentDiagnostics.excludedSegmentCount;
                    const warnings = segmentDiagnostics.warningSegmentCount;
                    segmentDetailsButton.textContent = sourceView ? 'Source view ▾'
                        : excluded ? `${excluded} ${excluded === 1 ? 'segment' : 'segments'} excluded ▾`
                            : `${warnings} ${warnings === 1 ? 'segment' : 'segments'} to review ▾`;
                    segmentDetailsButton.title = 'Review GPX segment interpretation';
                    line.append(segmentDetailsButton);
                }
                subLines.push(line);
            }
            if (hasTime) {
                const completeTime = activeMetrics.timeQuality.status === 'complete';
                txt += ` | ${completeTime ? 'Time' : 'Known time span'}: ${fmtTime(totalMs)}`;
                const timing = document.createElement('div');
                timing.className = 'bpb-gpx-timing';
                const addTime = (text: string, className = '') => {
                    const item = document.createElement('span');
                    item.className = className;
                    item.textContent = text;
                    timing.append(item, ' ');
                    return item;
                };
                if (completeTime && summitMs > startMs) {
                    const timeToSummit = summitMs - startMs;
                    const timeBack = endMs - summitMs;
                    addTime(`Start time: ${formatTimeStr(startMs, startMs, isMultiDay)}`);
                    addTime(`Summit time: ${formatTimeStr(summitMs, startMs, isMultiDay)} (${fmtTime(timeToSummit)} up)`);
                    addTime(`Back to car: ${formatTimeStr(endMs, startMs, isMultiDay)} (${fmtTime(timeBack)} back)`);
                } else if (completeTime) {
                    addTime(`Start time: ${formatTimeStr(startMs, startMs, isMultiDay)}`);
                    addTime(`Back to car: ${formatTimeStr(endMs, startMs, isMultiDay)}`);
                } else {
                    addTime(`First known time: ${formatTimeStr(startMs, startMs, isMultiDay)}`);
                    addTime(`Last known time: ${formatTimeStr(endMs, startMs, isMultiDay)}`);
                }
                const zone = addTime(`Mountain time (${mountainZoneLabel(startMs)})`, 'bpb-gpx-timezone');
                zone.title = 'Times in the mountain’s local time';
                subLines.push(timing);
                if (campingSpots.length > 0) {
                    const spotStrs = campingSpots.map(s => `Day ${s.day} (${s.lat.toFixed(5)}, ${s.lon.toFixed(5)})`).join(' | ');
                    subLines.push(subLine(`Possible Camping: ${spotStrs}`, { color: TONE.faint, fontSize: '0.95em', marginTop: '2px' }));
                }
            }
            qualityLines.forEach(text => {
                subLines.push(subLine(text, {
                    color: TONE.sub,
                    fontSize: '0.95em',
                    marginTop: '3px',
                    fontStyle: 'normal'
                }));
            });
            if (!metricNote) txt += ` · ${pointCountText}`;
            // Rewriting identical text would make this live region speak again.
            if (stats.textContent !== txt) stats.textContent = txt;
            if (hasSegmentDetails) stats.setAttribute('aria-label', `${sourceView ? 'Source view' : 'Interpreted view'}. ${txt}`);
            else stats.removeAttribute('aria-label');
            subStats.replaceChildren(...subLines);
            if (disclosureFocused) segmentDetailsButton.focus({ preventScroll: true });
            if (hasSegmentDetails && segmentDiagnostics && analysisViews) {
                const d = segmentDiagnostics;
                const activeCount = sourceView ? d.sourcePointCount : d.sourcePointCount - d.excludedPointCount;
                const summary = document.createElement('p');
                summary.textContent = `${activeCount.toLocaleString()} points used${d.excludedSegmentCount ? `; ${sourceView ? 0 : d.excludedPointCount} points excluded` : ''}. `
                    + (sourceView ? 'All source segments are shown with the usual metric adjustments.' : 'Interpreted view.');
                const comparison = document.createElement('p');
                const original = analysisViews.source;
                const interpreted = analysisViews.interpreted;
                comparison.textContent = `Source → interpreted: ${formatDistanceM(original.distanceM)} → ${formatDistanceM(interpreted.distanceM)}; `
                    + `${fmtTime(original.endMs - original.startMs)} → ${fmtTime(interpreted.endMs - interpreted.startMs)}.`;
                const inventory = document.createElement('ul');
                for (const segment of d.inventory) {
                    const item = document.createElement('li');
                    const donor = (segment.donorSegmentId ?? 0) + 1;
                    const evidence = segment.evidence.comparisons?.[0];
                    const reasons: Record<SegmentDispositionReason, string> = {
                        'degenerate-duplicate': `Exact coordinate copy of segment ${donor}, with all-zero elevations and one repeated timestamp.`,
                        'isolated-distant-point': evidence ? `Appears unrelated: an isolated point ${fmtTime(evidence.timeGapMs)} outside segment ${donor}’s time range and ${formatDistanceM(evidence.pathDistanceM)} from its path.` : '',
                        'ambiguous-duplicate': 'Multiple matching recordings; no unambiguous counterpart.',
                        'ambiguous-activity': 'Distant isolated point, but multiple recordings make activity membership uncertain.',
                        'constant-time': 'The route moves, but every timestamp is identical.',
                    };
                    const disposition = segment.disposition === 'excluded'
                        ? sourceView ? 'Included in source view; excluded from interpreted view' : 'Excluded from interpreted view'
                        : segment.disposition === 'warning' ? 'Included — review suggested' : 'Retained';
                    const reasonText = segment.reason ? reasons[segment.reason] || '' : '';
                    item.textContent = `Segment ${segment.sourceSegmentId + 1} (${segment.pointCount} ${segment.pointCount === 1 ? 'point' : 'points'}): ${disposition}. ${reasonText}`;
                    inventory.append(item);
                }
                const boundary = document.createElement('p');
                boundary.textContent = 'The GPX download and files sent to map providers are unchanged. Peakbagger’s native map may still show the source route.';
                segmentExplanation.replaceChildren(summary, ...(d.excludedSegmentCount ? [comparison] : []), inventory, boundary);
                segmentViewButton.hidden = !d.excludedSegmentCount;
                segmentViewLabel.textContent = sourceView ? 'Use interpreted view' : 'Show all source segments';
            }

            // Map adjusted arrays
            const distanceData: ChartDatum<AnalyzerPoint>[] = [];
            const timeData: ChartDatum<AnalyzerPoint>[] = [];
            const appendChartPoint = (
                target: ChartDatum<AnalyzerPoint>[],
                point: AnalyzerPoint,
                x: number,
                y: number,
                groupProperty: 'coordinateGroup' | 'timeCoordinateGroup' = 'coordinateGroup',
            ) => {
                const previous = target.at(-1)?._raw;
                if (previous && previous[groupProperty] !== point[groupProperty]) {
                    target.push({ x, y: null, _raw: null });
                }
                target.push({ x, y, _raw: point });
            };
            if (chartMode === 'elevation') {
                chartData.forEach(d => {
                    if (!('eleM' in d)) return;
                    const eleConv = parseFloat((d.eleM * eMult).toFixed(0));
                    appendChartPoint(
                        distanceData,
                        d,
                        parseFloat((d.distM * dMult).toFixed(2)),
                        eleConv
                    );
                });
                timeChartData.forEach(d => {
                    if (!('eleM' in d)) return;
                    const eleConv = parseFloat((d.eleM * eMult).toFixed(0));
                    appendChartPoint(timeData, d, d.ms, eleConv, 'timeCoordinateGroup');
                });
            } else if (chartMode === 'progress') {
                timeChartData.forEach(d => {
                    appendChartPoint(
                        timeData,
                        d,
                        d.ms,
                        parseFloat((d.distM * dMult).toFixed(2)),
                        'timeCoordinateGroup'
                    );
                });
            } else {
                chartData.forEach(d => {
                    appendChartPoint(
                        distanceData,
                        d,
                        parseFloat((d.distM * dMult).toFixed(2)),
                        0
                    );
                });
            }

            // Initial series visibility follows the setting, but only when both
            // series exist (a time series needs timestamps). The legend's click
            // handler can still reveal the hidden one for this view; it doesn't
            // write the setting, so the peek is transient.
            const seriesPref = resolveChartSeries(BPB.get());
            const splittable = chartMode === 'elevation' && hasTimeSeries;
            const hideDistance = splittable && seriesPref === 'time';
            const hideTime = splittable && seriesPref === 'distance';

            const selectedPointRadius = (context: { raw?: ChartDatum<AnalyzerPoint> }) =>
                context.raw?._raw === chartData[selectedCoordinateIndex] ? 5 : 0;
            const datasets: ChartDataset[] = [];
            if (chartMode === 'elevation') {
                datasets.push({
                    label: 'Elevation by Distance',
                    data: distanceData,
                    hidden: hideDistance,
                    _bpbSeries: 'distance',
                    borderColor: '#fc4c02',
                    backgroundColor: 'rgba(252, 76, 2, 0.15)',
                    borderWidth: 2, fill: true, tension: 0.2, yAxisID: 'y', xAxisID: 'x',
                    pointRadius: selectedPointRadius, pointHoverRadius: 5, hitRadius: 40
                });
                if (hasTimeSeries) {
                    datasets.push({
                        label: 'Elevation by Time',
                        data: timeData,
                        hidden: hideTime,
                        _bpbSeries: 'time',
                        borderColor: '#6ab0de',
                        backgroundColor: 'rgba(0, 127, 182, 0.15)',
                        borderWidth: 2, fill: true, tension: 0.2, yAxisID: 'y', xAxisID: 'xTime',
                        pointRadius: selectedPointRadius, pointHoverRadius: 5, hitRadius: 40
                    });
                }
            } else if (chartMode === 'progress') {
                datasets.push({
                    label: 'Distance over Time',
                    data: timeData,
                    _bpbSeries: 'time',
                    borderColor: '#6ab0de',
                    backgroundColor: 'rgba(0, 127, 182, 0.12)',
                    borderWidth: 2, fill: false, tension: 0.15, yAxisID: 'yDistance', xAxisID: 'xTime',
                    pointRadius: selectedPointRadius, pointHoverRadius: 5, hitRadius: 40
                });
            } else {
                datasets.push({
                    label: 'Route Position',
                    data: distanceData,
                    _bpbSeries: 'distance',
                    borderColor: '#fc4c02',
                    backgroundColor: 'rgba(252, 76, 2, 0.15)',
                    borderWidth: 3, fill: false, tension: 0, yAxisID: 'yRoute', xAxisID: 'x',
                    pointRadius: selectedPointRadius, pointHoverRadius: 5, hitRadius: 40
                });
            }

            // One formatter owns the visual tooltip and the semantic selected-
            // point announcement. A missing elevation, time, or grade stays
            // absent instead of being restated as zero or inferred data.
            const formatChartPoint = (
                point: AnalyzerPoint | null | undefined,
                dataset: ChartDataset,
                y: number | null,
            ): { title: string; label: string; afterBody: string[] } => {
                if (!point) return { title: '', label: '', afterBody: [] };
                const title = chartMode === 'progress'
                    ? `Time: ${formatTimeStr(point.ms, startMs, isMultiDay)}`
                    : `Distance: ${(point.distM * dMult).toFixed(2)} ${dUnit}`;
                let label: string;
                if (chartMode === 'progress') {
                    label = `Distance traveled: ${(point.distM * dMult).toFixed(2)} ${dUnit}`;
                } else if (chartMode === 'route') {
                    label = 'Recorded route position';
                } else {
                    label = `${dataset.label}: ${y} ${eUnit}`;
                    if ('grade' in point && Number.isFinite(point.grade)) label += ` (Grade: ${point.grade.toFixed(1)}%)`;
                }
                const afterBody = chartMode !== 'progress'
                    && hasTime && Number.isFinite(point.ms) && point.ms > 0
                    ? [`Time: ${formatTimeStr(point.ms, startMs, isMultiDay)}`]
                    : [];
                return { title, label, afterBody };
            };

            selectedChartValues = (point: AnalyzerPoint) => {
                const values: string[] = [];
                const add = (value: string) => {
                    if (value && !values.includes(value)) values.push(value);
                };
                datasets.forEach((dataset, index) => {
                    if (chartInstance && !chartDatasetVisible(chartInstance, index)) return;
                    const plotted = dataset.data.find(candidate => candidate?._raw === point);
                    if (!plotted || plotted.y == null) return;
                    const formatted = formatChartPoint(point, dataset, plotted.y);
                    add(formatted.title);
                    add(formatted.label);
                    formatted.afterBody.forEach(add);
                });
                return values;
            };

            // Match the legend handler's rule: one series visible -> index mode.
            const startsSingle = datasets.length === 1 || hideDistance || hideTime;

            const maxDist = parseFloat((activeMetrics.distanceM * dMult).toFixed(2));
            const distanceAxis = {
                type: 'linear',
                position: 'bottom',
                min: 0,
                max: maxDist > 0 ? maxDist : 1,
                title: { display: true, text: `Distance (${dUnit})`, color: p.axisTitle },
                grid: { color: p.chartGrid },
                ticks: { maxTicksLimit: 10, color: p.chartText, callback: (v: number | string) => parseFloat(String(v)).toFixed(1) + ` ${dUnit}` }
            };
            const timeAxis = (position: 'top' | 'bottom') => ({
                type: 'linear',
                position,
                min: startMs,
                max: endMs > startMs ? endMs : startMs + 1000,
                title: { display: true, text: 'Time', color: p.timeAxis },
                ticks: {
                    maxTicksLimit: 10,
                    color: p.timeAxis,
                    callback: (v: number | string) => formatTimeStr(Number(v), startMs, isMultiDay)
                },
                grid: position === 'top' ? { drawOnChartArea: false } : { color: p.chartGrid }
            });
            const scales: Record<string, unknown> = chartMode === 'elevation'
                ? {
                    x: distanceAxis,
                    ...(hasTimeSeries ? { xTime: timeAxis('top') } : {}),
                    y: {
                        type: 'linear', position: 'left',
                        title: { display: true, text: `Elevation (${eUnit})`, color: p.axisTitle },
                        grid: { color: p.chartGrid },
                        ticks: { color: p.chartText }
                    }
                }
                : chartMode === 'progress'
                    ? {
                        xTime: timeAxis('bottom'),
                        yDistance: {
                            type: 'linear', position: 'left', min: 0,
                            max: maxDist > 0 ? maxDist : 1,
                            title: { display: true, text: `Distance traveled (${dUnit})`, color: p.axisTitle },
                            grid: { color: p.chartGrid },
                            ticks: { color: p.chartText }
                        }
                    }
                    : {
                        x: distanceAxis,
                        yRoute: { display: false, min: -1, max: 1 }
                    };

            const syncChartInteraction = () => {
                if (!chartInstance) return;
                const activeChart = chartInstance;
                const visible = datasets.reduce((count, _dataset, index) =>
                    count + (chartDatasetVisible(activeChart, index) ? 1 : 0), 0);
                chartInstance.options.interaction = visible === 1
                    ? { mode: 'index', intersect: false }
                    : { mode: 'nearest', intersect: true, axis: 'xy' };
            };
            const syncChartLegend = () => {
                chartLegend.querySelectorAll<HTMLButtonElement>('[data-dataset-index]').forEach(button => {
                    const index = Number(button.dataset.datasetIndex);
                    button.setAttribute('aria-pressed', String(chartDatasetVisible(chartInstance, index)));
                });
            };
            const toggleChartSeries = (index: number) => {
                if (!chartInstance) return;
                const visible = !chartDatasetVisible(chartInstance, index);
                if (typeof chartInstance.setDatasetVisibility === 'function') {
                    chartInstance.setDatasetVisibility(index, visible);
                } else {
                    chartInstance.data.datasets[index].hidden = !visible;
                }
                syncChartInteraction();
                syncChartLegend();

                const selectedPoint = chartData[selectedCoordinateIndex];
                const selectedSeriesVisible = datasets.some((dataset, datasetIndex) =>
                    dataset._bpbSeries === selectedCoordinateSeries
                    && chartDatasetVisible(chartInstance, datasetIndex));
                if (selectedPoint && !selectedSeriesVisible) {
                    const fallback = datasets.find((dataset, datasetIndex) =>
                        chartDatasetVisible(chartInstance, datasetIndex)
                        && coordinatePointsFor(dataset._bpbSeries).includes(selectedPoint));
                    if (fallback) {
                        selectedCoordinateSeries = fallback._bpbSeries;
                    } else {
                        selectedCoordinateIndex = -1;
                        syncCoordinateSelection();
                    }
                }
                if (selectedCoordinateIndex >= 0) {
                    setCoordinateStatus(selectedCoordinateAnnouncement());
                }
                chartInstance.update('none');
                restoreSelectedRouteHighlight();
            };

            const chartOptions: ChartOptionsConfig = {
                responsive: true, maintainAspectRatio: false,
                animation: false,
                interaction: startsSingle ? { mode: 'index', intersect: false } : { mode: 'nearest', intersect: true, axis: 'xy' },
                onHover: (event, activeElements) => {
                    // FRAGILE DEPENDENCY: the hover-to-highlight-on-map
                    // feature reaches into Peakbagger's own MasterMap iframe
                    // and uses two private, undocumented globals it defines
                    // there -- the Leaflet instance `mapsPlaceholder` and
                    // Leaflet itself as `L`. These are same-origin (so
                    // reachable) but outside our control; if Peakbagger
                    // renames or restructures them this feature stops
                    // working. It fails closed (the guard below simply skips
                    // the marker), so the chart itself is unaffected.
                    let hoveredPoint: AnalyzerPoint | null = null;
                    let hoverSeries: ChartSeries = 'distance';

                    if (activeElements.length > 0) {
                        const datasetIndex = activeElements[0].datasetIndex;
                        const idx = activeElements[0].index;
                        const dataset = datasets[datasetIndex];
                        const candidate = dataset?.data[idx]?._raw;
                        hoverSeries = dataset?._bpbSeries || 'distance';
                        if (candidate && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lon)) hoveredPoint = candidate;
                    }

                    if (hoveredPoint) {
                        renderRouteHighlight(hoveredPoint, hoverSeries);
                        // Chart.js also invokes onHover for clicks; the native
                        // click handler already owns persistent selection.
                        if (event?.type !== 'click') {
                            previewSunPoint(hoveredPoint);
                            timeCursor.hover(withClockReading(hoveredPoint), activeMetrics.timeQuality);
                        }
                    } else {
                        restoreSelectedRouteHighlight();
                        restoreSelectedSun();
                    }
                },
                plugins: {
                    legend: {
                        display: false
                    },
                    tooltip: {
                        filter: (_tooltipItem, index) => index === 0,
                        callbacks: {
                            title: items => {
                                const item = items[0];
                                return item ? formatChartPoint(
                                    item.raw?._raw,
                                    item.dataset,
                                    item.parsed?.y ?? null
                                ).title : '';
                            },
                            label: item => formatChartPoint(
                                item.raw?._raw,
                                item.dataset,
                                item.parsed?.y ?? null
                            ).label,
                            afterBody: items => {
                                const item = items[0];
                                return item ? formatChartPoint(
                                    item.raw?._raw,
                                    item.dataset,
                                    item.parsed?.y ?? null
                                ).afterBody : [];
                            }
                        }
                    }
                },
                scales
            };
            if (chartInstance?.data && chartInstance?.options) {
                // Chart.js keys visibility to the dataset objects replaced here,
                // so carry the reader's legend choice across a redraw.
                const activeChart = chartInstance, previous = activeChart.data.datasets;
                if (!resetSeriesVisibility && previous.length === datasets.length
                    && previous.every((dataset, index) => dataset.label === datasets[index].label)) {
                    datasets.forEach((dataset, index) => { dataset.hidden = !chartDatasetVisible(activeChart, index); });
                }
                chartInstance.data.datasets = datasets;
                Object.assign(chartInstance.options, chartOptions);
                if (resetSeriesVisibility && typeof chartInstance.setDatasetVisibility === 'function') {
                    const setVisibility = chartInstance.setDatasetVisibility.bind(chartInstance);
                    datasets.forEach((dataset, index) =>
                        setVisibility(index, dataset.hidden !== true));
                }
                syncChartInteraction();
                chartInstance.update('none');
            } else {
                if (chartInstance) chartInstance.destroy();
                chartInstance = new Chart(canvas.getContext('2d'), {
                    type: 'line',
                    data: { datasets },
                    options: chartOptions
                });
            }
            chartLegend.replaceChildren(...datasets.map((dataset, index) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.datasetIndex = String(index);
                const swatch = document.createElement('span');
                swatch.className = 'bpb-gpx-legend-swatch';
                swatch.setAttribute('aria-hidden', 'true');
                swatch.style.backgroundColor = dataset.borderColor;
                const label = document.createElement('span');
                label.textContent = dataset.label;
                button.append(swatch, label);
                button.addEventListener('click', () => toggleChartSeries(index));
                return button;
            }));
            syncChartLegend();
            syncCoordinateSelection();
            if (isCoordinatePoint(chartData[selectedCoordinateIndex])) {
                selectSunPoint(chartData[selectedCoordinateIndex]);
            }
        };

        if (typeof ResizeObserver === 'function') {
            chartResizeObserver = new ResizeObserver(() => {
                // A column resize can wrap the chart without changing the map
                // or window size. Clear the side layout's sticky map before it
                // can scroll over the chart in the next row.
                syncRouteExplorerLayout();
                if (!metrics.routePoints?.length || chartPointBudget() === lastChartPointBudget) return;
                if (chartResizeFrame !== null) cancelAnimationFrame(chartResizeFrame);
                chartResizeFrame = requestAnimationFrame(() => {
                    chartResizeFrame = null;
                    if (metrics.routePoints?.length) renderData();
                });
            });
            chartResizeObserver.observe(canvasContainer);
            if (routeExplorer) chartResizeObserver.observe(routeExplorer);
        }

        unitSelect.addEventListener('change', () => {
            BPB.setTrackUnits(unitSelect.value);
            if (metrics.routePoints?.length) renderData();
        });

        const bindRouteColor = (
            control: { input: HTMLInputElement },
            key: 'mapRouteColor' | 'mapRouteCasingColor',
        ) => control.input.addEventListener('change', () => {
            BPB.set({ [key]: control.input.value });
            syncRouteStyleControls();
            removeRouteOverlay();
            scheduleRouteOverlay();
        });
        bindRouteColor(routeColorControl, 'mapRouteColor');
        bindRouteColor(routeCasingColorControl, 'mapRouteCasingColor');

        // Live updates are scoped by setting owner. In particular, changing a
        // map layer must not needlessly rebuild the chart or route overlay.
        BPB.subscribe((settings, changed) => {
            if (changed(['showSunMoon']) && sunCalculator) {
                sunCalculator.element.hidden = !settings.showSunMoon;
            }

            if (changed(['mapViewportWidth', 'mapViewportHeight'])) {
                applyMapViewportSize(resolveMapViewportSize(settings));
            }
            if (changed(['mapRouteColor', 'mapRouteWidth', 'mapRouteCasingColor', 'mapRouteCasingWidth'])) {
                syncRouteStyleControls();
                removeRouteOverlay();
                scheduleRouteOverlay();
            }
            if (changed(['enable3dMap'])) syncTerrainAvailability(settings);
            if (coordinator.isOpen()) {
                if (changed(['mapRouteColor', 'mapRouteWidth', 'mapRouteCasingColor', 'mapRouteCasingWidth', 'theme'])) {
                    postTerrain('update', {
                        routeStyle: resolveMapRouteStyle(settings),
                        theme: effectiveTheme(settings.theme)
                    });
                }
            }
            if (changed(['units', 'distanceUnits', 'elevationUnits', 'theme', 'chartDefaultSeries'])) {
                unitSelect.value = unitPreference(settings);
                if (metrics.routePoints?.length) {
                    renderData({ resetSeriesVisibility: changed(['chartDefaultSeries']) });
                }
                else applyPanelTheme();
            }
        });

        const findCampingSpots = () => {
            campingSpots = [];
            if (!hasTime || metrics.timeQuality?.status !== 'complete') return;
            const timePoints = metrics.timePoints ?? [];
            timePoints.forEach((point, index) => {
                const prev = timePoints[index - 1];
                if (!prev || prev.timeCoordinateGroup !== point.timeCoordinateGroup) return;
                const prevDay = getRelativeDay(prev.ms, startMs);
                if (getRelativeDay(point.ms, startMs) > prevDay) {
                    campingSpots.push({ day: prevDay, lat: prev.lat, lon: prev.lon });
                }
            });
        };
        const applyAnalysisView = () => {
            if (!segmentDiagnostics || !analysisViews) return;
            const selectedId = chartData[selectedCoordinateIndex]?.sourcePointId;
            const selectedSeries = selectedCoordinateSeries;
            clearCoordinateFeedbackTimer();
            clearHoverSunPreview();
            renderRouteHighlight(null);
            removeRouteOverlay();
            const restartTerrain = coordinator.isOpen();
            if (restartTerrain) coordinator.reset();
            const activeMetrics = sourceView ? analysisViews.source : analysisViews.interpreted;
            metrics = activeMetrics;
            mapRouteSegments = GpxMetrics.sanitizeMapRouteSegments(segmentDiagnostics.inventory
                .filter(s => sourceView || s.disposition !== 'excluded')
                .map(s => s.points.map(point => [point.lat, point.lon])));
            coordinator.update();
            scheduleRouteOverlay();
            hasTime = activeMetrics.hasTime;
            chartMode = activeMetrics.points.length ? 'elevation' : hasTime ? 'progress' : 'route';
            startMs = activeMetrics.startMs;
            endMs = activeMetrics.endMs;
            summitMs = activeMetrics.summitMs;
            totalMs = hasTime ? endMs - startMs : 0;
            mountainDayCache.clear();
            const startPoint = activeMetrics.routePoints[0];
            mountainZone = startPoint ? MountainTime.resolve(startPoint.lat, startPoint.lon) : null;
            // A reading the user chose survives a segment-view switch, whose
            // stray points could otherwise fail the check and drop it silently.
            if (!readAsLocal) {
                localClock = startPoint && hasTime && activeMetrics.timeQuality.status === 'complete'
                    ? suggestLocalClock({ lat: startPoint.lat, lon: startPoint.lon, zone: mountainZone, startMs, endMs })
                    : null;
            }
            syncClockNotice();
            findCampingSpots();
            if (!activeMetrics.routePoints.length) {
                renderUnavailable('No valid track points found. Download the GPX to inspect its recorded data.');
                return;
            }
            const pointSource: AnalyzerPoint[] = chartMode === 'elevation' ? activeMetrics.points : activeMetrics.routePoints;
            const survivingPoint = selectedId ? pointSource.find(point => point.sourcePointId === selectedId) : null;
            selectedCoordinateExcluded = Boolean(selectedId && !survivingPoint);
            renderData({ selectedPoint: survivingPoint });
            if (survivingPoint) selectCoordinateIndex(chartData.indexOf(survivingPoint), selectedSeries);
            if (restartTerrain) coordinator.start();
        };
        const chooseClock = (local: boolean) => {
            if (readAsLocal === local) return;
            readAsLocal = local;
            // The text above the notice can lose a line, such as a false camp.
            // Hold its height so the pressed button stays under the pointer.
            const heights = clockShiftedText.map(element => element.getBoundingClientRect().height);
            syncClockNotice();
            findCampingSpots();
            renderData();
            clockShiftedText.forEach((element, index) => { element.style.minHeight = `${heights[index]}px`; });
        };
        recordedClock.button.addEventListener('click', () => chooseClock(false));
        localClockOption.button.addEventListener('click', () => chooseClock(true));
        segmentViewButton.addEventListener('click', () => {
            sourceView = !sourceView;
            applyAnalysisView();
        });

        // 5. Native DOM XML Extraction Engine
        const RETRYABLE_GPX_ERRORS = new Set([
            'cloudflare', 'signed-out', 'network', 'timeout', 'response-read', 'rate-limit', 'server'
        ]);
        let loadGeneration = 0;
        const loadGpx = async () => {
            const generation = ++loadGeneration;
            readAsLocal = false;
            localClock = null;
            timeCursor.select(null);
            resetSun('Loading GPX data…');
            retryButton.disabled = true;
            delete stats.dataset.state;
            stats.textContent = 'Analyzing GPX data…';
            try {
                const response = await fetchPeakbaggerDocument(gpxLink.href, {
                    kind: 'gpx',
                    mimeType: 'text/xml',
                });
                if (generation !== loadGeneration) return;
                if (response.kind !== 'ok') {
                    renderUnavailable(PeakbaggerError.message(response.error), {
                        retryable: RETRYABLE_GPX_ERRORS.has(response.error?.code),
                    });
                    return;
                }
                const xml = response.document;
                const parsedGpx = GpxParse.parseGpxDocument(xml, {
                    includeQuality: true,
                    allowEmpty: true,
                });
                const trackPointCount = parsedGpx.segments
                    .reduce((count, segment) => count + segment.length, 0);
                if (!trackPointCount) {
                    renderUnavailable('No track points found. Download the GPX to inspect its recorded data.');
                    return;
                }
                const diagnostics = diagnoseGpxSegments(parsedGpx.segments);
                segmentDiagnostics = diagnostics;
                const computeView = (allSource: boolean): AnalyzerMetrics => {
                    const inputs = diagnosticMetricInputs(diagnostics, allSource);
                    const result = GpxMetrics.computeMetrics(inputs) as AnalyzerMetrics;
                    // Metric sourceIndex is local to its input. Attach the source
                    // identity before sampling; shared capture math stays unchanged.
                    for (const point of [...result.points, ...result.routePoints]) {
                        point.sourcePointId = inputs[point.sourceIndex].sourcePointId;
                    }
                    return result;
                };
                const sourceMetrics = computeView(true);
                analysisViews = {
                    source: sourceMetrics,
                    interpreted: diagnostics.excludedSegmentCount ? computeView(false) : sourceMetrics,
                };
                sourceView = false;
                applyAnalysisView();

            } catch (e) {
                if (generation !== loadGeneration) return;
                const gpxError = e as { code?: unknown; message?: unknown } | null | undefined;
                const knownMessage = (gpxError?.code === 'invalid-gpx' || gpxError?.code === 'gpx-too-large')
                    && typeof gpxError.message === 'string'
                    ? gpxError.message
                    : 'Better Peakbagger could not parse the GPS track. Download the GPX to inspect it.';
                renderUnavailable(knownMessage);
                if (!gpxError?.code) console.error(e);
            }
        };
        retryButton.addEventListener('click', () => { void loadGpx(); });
        void loadGpx();
    };

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', initChart);
    } else {
        void initChart();
    }
};
void run();
