// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — pure settings schema: defaults, bounds, and validators.
// This file intentionally has no DOM or extension-API dependency, so unlike
// src/settings/settings.js it can also load in the page MAIN world (the GPX analyzer and
// Full Screen/Peak map coordinators) and in the extension-owned terrain frame.
//
// Those surfaces receive settings over window.postMessage, which crosses a
// trust boundary, so they must re-validate rather than trust the sender. They
// re-validate with *these* functions so a bound or default cannot silently
// diverge between the storage writer and the page-world readers — the same
// reason the shared geometry lives in src/gpx/gpx-metrics.js.
//
// src/settings/settings.js owns storage access and layers it on top of this module.

import { photoToolPreferences as ToolPreferences } from '../photos/photo-tool-preferences.ts';
import { customOverlaySchema } from '../maps/custom-overlay-schema.ts';
import { readStravaSports } from '../maps/strava-sports.ts';
import { MAPTOOLKIT_CODE, REGIONAL_BASEMAPS } from '../maps/basemap-codes.ts';
import { cleanExperimentalChoices, type ExperimentalChoices } from './experimental-features.ts';

// Stored and bridged values are untrusted until they pass through this schema.
const fields = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;

const PEAK_MAP_LAYERS = new Set(['L_AG', 'L_OT', 'L_AI']);
const peakMapRaster = (value: unknown) => typeof value === 'string' && PEAK_MAP_LAYERS.has(value);
const MAP_LAYERS = new Set([...PEAK_MAP_LAYERS, ...REGIONAL_BASEMAPS, 'L_AU', 'L_CT', 'L_MT', 'L_FS', 'L_3D', 'L_SN', 'L_OS', 'B_B1', 'G_SA']);
const CHART_DEFAULT_SERIES = Object.freeze(['both', 'distance', 'time']);
const SLOPE_SOURCES = Object.freeze(['aws', 'usgs'] as const);
// Distinct from SlopeSource in src/maps/slope-grid.ts, which names elevation inputs.
export type SlopeProvider = (typeof SLOPE_SOURCES)[number];
const FAVORITES_SOURCES = Object.freeze(['buddies', 'custom']);
const MAP_PROVIDERS = Object.freeze(['gaia', 'onx', 'alltrails', 'caltopo']);
const PEAK_FILTER_ORDER = Object.freeze(['fav', 'gps', 'tr', 'link', 'beta', 'month']);
const PERSONAL_FILTER_ORDER = Object.freeze(['gps', 'tr', 'link', 'beta', 'month']);
const PEAK_CARD_ORDER = Object.freeze(['sun', 'weather', 'cloud', 'snow']);
// The first forecast slot follows the user's preference across countries.
// Border peaks can have up to eight distinct sources (one per Nation entry).
const PEAK_LINK_ORDER = Object.freeze(['windy', 'copernicus', 'airnow', 'cascadeclimbers', 'avalanche',
    ...Array.from({ length: 7 }, (_, index) => `avalanche-${index + 2}`)]);

const REPORT_EDITOR_MODES = Object.freeze(['rich', 'markdown', 'plain']);
const UNIT_KEYS = Object.freeze({
    distance: 'distanceUnits', elevation: 'elevationUnits',
    temperature: 'temperatureUnits', precipitation: 'precipitationUnits', wind: 'windUnits'
});
const unitOverride = (value: unknown) => ['default', 'metric', 'imperial'].includes(value as string) ? value as string : 'default';
// The existing page-world `units` control now writes only these two overrides.
// Keep the default and every weather preference outside that write boundary.
const trackUnitsPatch = (value: unknown) => ['default', 'auto', 'metric', 'imperial'].includes(value as string)
    ? { distanceUnits: value === 'auto' ? 'default' : value, elevationUnits: value === 'auto' ? 'default' : value }
    : {};

// The one definition of the extension's route look. Every surface that
// draws or validates a route resolves through ROUTE_STYLE and BOUNDS.
const ROUTE_STYLE = { color: '#d9483b', width: 5, casingColor: '#ffffff', casingWidth: 9 };
const VIEWPORT = { width: 450, height: 450 };
const MAP_OVERLAY_OPACITY = Object.freeze({ sentinel: 100, snow: 60, slope: 60, land: 25, snotel: 100, wildfire: 100, avalanche: 40, cell: 50, strava: 60 });
const MAP_OVERLAY_IDS = Object.freeze(Object.keys(MAP_OVERLAY_OPACITY));
const MAP_LAND_TYPE_IDS = Object.freeze(['BLM', 'USFS', 'FED', 'STAT', 'LOC', 'TRIB', 'CROWN', 'AGENCY', 'FIRST_NATIONS']);
const mapLandTypes = (value?: unknown) => value === undefined ? [...MAP_LAND_TYPE_IDS]
    : Array.isArray(value) && value.length <= 64 ? MAP_LAND_TYPE_IDS.filter(id => (value as unknown[]).includes(id)) : [];
const MAP_CARRIER_IDS = Object.freeze(['att', 'tmo', 'vzw']);
const mapCarriers = (value?: unknown) => value === undefined ? [...MAP_CARRIER_IDS]
    : Array.isArray(value) && value.length <= 64 ? MAP_CARRIER_IDS.filter(id => (value as unknown[]).includes(id)) : [];
const mapOverlayPreferences = (value?: unknown) => ({ ...Object.fromEntries(MAP_OVERLAY_IDS.map(id => [id,
    !['snotel', 'wildfire'].includes(id) && Number.isFinite(fields(value)[id])
        ? Math.round(Math.max(0, Math.min(100, fields(value)[id] as number))) : MAP_OVERLAY_OPACITY[id as keyof typeof MAP_OVERLAY_OPACITY],
])), landTypes: mapLandTypes(fields(value).landTypes), carriers: mapCarriers(fields(value).carriers), stravaSports: readStravaSports(fields(value).stravaSports) });
const mapOverlayState = (value?: unknown) => {
    const preferences = mapOverlayPreferences(Object.fromEntries(MAP_OVERLAY_IDS.map(id => [id, fields(fields(value)[id]).opacity])));
    return Object.fromEntries(MAP_OVERLAY_IDS.map(id => [id, {
        enabled: fields(fields(value)[id]).enabled === true, opacity: (preferences as Record<string, unknown>)[id] as number,
    }]));
};
const BOUNDS = {
    routeWidth: { min: 1, max: 12 },
    routeCasingWidth: { min: 3, max: 20 },
    viewportWidth: { min: 320, max: 4096 },
    viewportHeight: { min: 240, max: 720 },
    terrainCacheLimitMb: { min: 0, max: 2048 },
    peakMapPanelWidth: { min: 320, max: 1600 },
    reportImageWidth: { min: 64, max: 1600 },
    garminCheckHours: { min: 0, max: 168 },
    garminRecentDays: { min: 1, max: 365 }
};
const validCalendarDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

const DEFAULTS = {
    units: 'auto', theme: 'system',
    bpbPeakWeatherModelPast: null, bpbPeakWeatherModelForecast: null, bpbSummitCloudModel: null,
    bpbPeakWeatherHourlyMetric: null, bpbAscentWeatherModel: null,
    bpbAscentWeatherColumn: null, bpbAscentWeatherSlot: null,
    bpbMapOverlayOpacityV1: null, bpbPhotoSharedStyle: null,
    ...Object.fromEntries(ToolPreferences.TYPES.map(type => [`bpbPhotoTool:${type}`, null])),
    distanceUnits: 'default', elevationUnits: 'default',
    temperatureUnits: 'default', precipitationUnits: 'default', windUnits: 'default',
    showSunMoon: true,
    showWeather: true,
    showSnotel: true,
    peakCardOrder: PEAK_CARD_ORDER,
    peakCardColumns: Object.freeze(Object.fromEntries(PEAK_CARD_ORDER.map(id => [id, 'map']))),
    peakSunCollapsed: false,
    peakWeatherCollapsed: false,
    ascentWeatherCollapsed: false,
    peakCloudCollapsed: false,
    peakSnowCollapsed: false,
    enable3dMap: false,
    retainWaypoints: true,
    removeGpxTimestamps: false,
    fillAscentDetails: true,
    fillTripInfo: true,
    fillWildernessNights: true,
    // Put the captured Garmin/Strava activity link into the ascent form's
    // "URL Link to External Trip Report" field when it is empty.
    fillExternalUrl: true,
    enableGarminInbox: true,
    // Mirror the waiting-for-peak-checks count on the toolbar icon.
    showInboxToolbarCount: true,
    garminCheckHours: 4,
    garminRecentDays: 30,
    garminHistoryStart: '',
    garminActivityTypes: 'walking',
    // Which GPX-chart series is shown by default: 'both', or only
    // 'distance' / 'time'. A legend click can still reveal the hidden one
    // for the current view without changing this preference.
    chartDefaultSeries: 'both',
    // Trip-report editor on the ascent add/edit form, and the last mode
    // the user wrote in ('plain' is the untouched native textarea).
    enableReportEditor: true,
    addReportCredit: false,
    loadInstagramAutomatically: false,
    reportEditorMode: 'rich',
    // Maximum display width attached to photos inserted from Photo Topos.
    // `null` is the user's explicit Original choice; uploaded pixels remain
    // full resolution either way.
    reportImageWidth: 640,
    // GitHub ascent and TR backup. The feature gate is device-local; the token and chosen repo deliberately do NOT live
    // in this schema (they must never sync) — src/github/github-auth.js owns those
    // in storage.local. Enabling backup also enables automatic save backup;
    // `autoGithubBackup` remains a derived compatibility field. Deletion mirroring is
    // a separate opt-in because it removes the extension-owned files from
    // the repository's current branch.
    enableGithubBackup: false,
    autoGithubBackup: false,
    removeGithubBackupOnDelete: false,
    // Automatic GitHub push of the settings backup file on change.
    // Deliberately independent of enableGithubBackup (that gate belongs to
    // ascent and TR backup); inert without a device-local token/repository.
    autoSettingsBackup: false,
    // Climber-list transfer needs explicit consent on this device and a local
    // GitHub connection. Existing installations retain their choices.
    autoFavoritesBackup: false,
    // Metadata-only photo-library recovery. Independent of ascent and TR backup;
    // the ImgBB key, deletion URLs, and pixels never enter this setting.
    autoPhotoLibraryBackup: false,
    mapRouteColor: ROUTE_STYLE.color, mapRouteWidth: ROUTE_STYLE.width,
    mapRouteCasingColor: ROUTE_STYLE.casingColor, mapRouteCasingWidth: ROUTE_STYLE.casingWidth,
    mapViewportWidth: VIEWPORT.width, mapViewportHeight: VIEWPORT.height,
    terrainCacheLimitMb: 512,
    // Who supplies slope shading. Device-only: it decides where viewed areas go.
    slopeSource: 'aws' as SlopeProvider,
    // The standalone peak map's side panel, in CSS px; null follows the window.
    peakMapPanelWidth: null as number | null,
    rememberMapLayer: false, mapLastLayer: '',
    // Keep the historical device key so existing picks work on all compatible maps.
    rememberedAscentMaptoolkit: false, peakMapLayerFallback: '',
    mapProviderOrder: MAP_PROVIDERS,
    mapProvidersEnabled: MAP_PROVIDERS,
    peakLinkOrder: PEAK_LINK_ORDER,
    // null preserves legacy site-local ordering until the first list visit.
    betaPeakFilterOrder: null,
    betaPersonalFilterOrder: null,
    favoritesSource: 'buddies',
    // Custom favorites always absorb a newly added Buddy. Removing the
    // corresponding favorite is destructive, so it remains opt-in.
    removeFavoriteWhenBuddyRemoved: false,
    // What the ascent filter's "Has beta" chip counts: an ascent
    // qualifies if it has any of the enabled signals.
    betaTr: true, betaTrMinWords: 1, betaGps: true, betaLink: true,
    // Open a default (oldest-first) ascent list sorted newest-first. A sort
    // chosen by clicking a column, or a non-default sort carried in the URL,
    // always wins; sort=ascentdate is the default order, not a chosen sort.
    betaSortDateDesc: false,
    // The user's explicit choices for src/settings/experimental-features.ts.
    // Device-only because an entry can disappear in any release.
    experimentalFeatures: Object.freeze({}) as ExperimentalChoices,
    // Set by the worker for an unpacked or temporary installation, where every
    // experimental feature is on. Never a preference and never exported.
    developmentInstall: false,
};

// These values describe this installation, never another device.
// The local-only keys never had a synced form to inherit.
const LOCAL_ONLY_KEYS = Object.freeze(['experimentalFeatures', 'developmentInstall', 'slopeSource']);
const DEVICE_KEYS = Object.freeze(['mapViewportWidth', 'mapViewportHeight', 'terrainCacheLimitMb', 'peakMapPanelWidth',
    'enableGithubBackup', 'autoGithubBackup', 'removeGithubBackupOnDelete',
    'autoSettingsBackup', 'autoFavoritesBackup', 'autoPhotoLibraryBackup', 'loadInstagramAutomatically',
    'rememberedAscentMaptoolkit', 'peakMapLayerFallback', ...LOCAL_ONLY_KEYS]);
const TRANSFER_KEYS = Object.freeze(DEVICE_KEYS.filter(key => !['mapViewportWidth', 'mapViewportHeight', 'terrainCacheLimitMb', 'peakMapPanelWidth', ...LOCAL_ONLY_KEYS].includes(key)));
const PERSONAL_KEYS = Object.freeze(Object.keys(DEFAULTS).filter(key => key.startsWith('bpb')));
const PORTABLE_KEYS = Object.freeze(Object.keys(DEFAULTS).filter(key => !DEVICE_KEYS.includes(key)));

const orderedIds = (value: unknown, allowed: readonly string[]) => {
    const unique = Array.isArray(value) ? [...new Set(value.filter(id => allowed.includes(id)))] : [];
    return [...unique, ...allowed.filter(id => !unique.includes(id))];
};

const clampWords = (value: unknown) => {
    const words = parseInt(value as string, 10);
    return Number.isFinite(words) && words > 0 ? words : DEFAULTS.betaTrMinWords;
};

const chartDefaultSeries = (value: unknown) => CHART_DEFAULT_SERIES.includes(value as string)
    ? value as string
    : DEFAULTS.chartDefaultSeries;
const favoritesSource = (value: unknown) => FAVORITES_SOURCES.includes(value as string)
    ? value as string
    : DEFAULTS.favoritesSource;
// Null, never a default: a reader without a confirmed choice must not guess
// which provider receives the viewed area.
const slopeSource = (value: unknown): SlopeProvider | null => SLOPE_SOURCES.find(id => id === value) ?? null;
const reportEditorMode = (value: unknown) => REPORT_EDITOR_MODES.includes(value as string)
    ? value as string
    : DEFAULTS.reportEditorMode;
const betaDefinitionFromSettings = (settings: unknown) => {
    const source = fields(settings);
    const definition = {
        tr: typeof source.betaTr === 'boolean' ? source.betaTr : DEFAULTS.betaTr,
        trMinWords: clampWords(source.betaTrMinWords),
        gps: typeof source.betaGps === 'boolean' ? source.betaGps : DEFAULTS.betaGps,
        link: typeof source.betaLink === 'boolean' ? source.betaLink : DEFAULTS.betaLink,
    };
    if (!definition.tr && !definition.gps && !definition.link) {
        definition.tr = DEFAULTS.betaTr;
        definition.gps = DEFAULTS.betaGps;
        definition.link = DEFAULTS.betaLink;
    }
    return definition;
};

const cleanColor = (value: unknown, fallback: string) =>
    typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;

const clampInteger = <Fallback,>(value: unknown, min: number, max: number, fallback: Fallback) => {
    const parsed = parseInt(value as string, 10);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

const routeColor = (value: unknown) => cleanColor(value, ROUTE_STYLE.color);
const routeCasingColor = (value: unknown) => cleanColor(value, ROUTE_STYLE.casingColor);
const routeWidth = (value: unknown) =>
    clampInteger(value, BOUNDS.routeWidth.min, BOUNDS.routeWidth.max, ROUTE_STYLE.width);
// The casing only reads as a casing when it is wider than the line it sits
// behind, so the route width raises this floor regardless of the setting.
const routeCasingWidth = (value: unknown, width: number) => Math.max(
    clampInteger(value, BOUNDS.routeCasingWidth.min, BOUNDS.routeCasingWidth.max, ROUTE_STYLE.casingWidth),
    width + 2
);

// Width is a pixel dimension so the default exactly preserves Peakbagger's
// original 450 px map. Values below the usable pixel minimum also cover the
// short-lived pre-release percentage schema; reset those to the original
// width instead of misreading 100% as 320 px. Oversized values still clamp.
const viewportWidth = (value: unknown) => {
    const parsed = parseInt(value as string, 10);
    return Number.isFinite(parsed) && parsed >= BOUNDS.viewportWidth.min
        ? Math.min(BOUNDS.viewportWidth.max, parsed)
        : VIEWPORT.width;
};
const viewportHeight = (value: unknown) =>
    clampInteger(value, BOUNDS.viewportHeight.min, BOUNDS.viewportHeight.max, VIEWPORT.height);

const terrainCacheLimitMb = (value: unknown) => clampInteger(
    value, BOUNDS.terrainCacheLimitMb.min, BOUNDS.terrainCacheLimitMb.max, DEFAULTS.terrainCacheLimitMb
);
const peakMapPanelWidth = (value: unknown) => value == null ? null : clampInteger(
    value, BOUNDS.peakMapPanelWidth.min, BOUNDS.peakMapPanelWidth.max, null
);
const reportImageWidth = (value: unknown) => value === null ? null : clampInteger(
    value, BOUNDS.reportImageWidth.min, BOUNDS.reportImageWidth.max, DEFAULTS.reportImageWidth
);

// Resolve an untrusted { color, width, casingColor, casingWidth } into a
// drawable route style. Callers whose field names differ (the BigMap
// bridge's wire shape, the stored mapRoute* settings) adapt at the call.
const routeStyle = (source: unknown) => {
    const input = fields(source);
    const width = routeWidth(input.width);
    return {
        color: routeColor(input.color),
        width,
        casingColor: routeCasingColor(input.casingColor),
        casingWidth: routeCasingWidth(input.casingWidth, width)
    };
};

const routeStyleFromSettings = (settings: unknown) => routeStyle({
    color: fields(settings).mapRouteColor,
    width: fields(settings).mapRouteWidth,
    casingColor: fields(settings).mapRouteCasingColor,
    casingWidth: fields(settings).mapRouteCasingWidth
});

const viewportSizeFromSettings = (settings: unknown) => ({
    width: viewportWidth(fields(settings).mapViewportWidth),
    height: viewportHeight(fields(settings).mapViewportHeight)
});

const clean = (raw: unknown): typeof DEFAULTS => {
    const input = fields(raw);
    const defaults: Record<string, unknown> = DEFAULTS;
    const s: Record<string, unknown> = { ...DEFAULTS, ...input };
    if (!['auto', 'imperial', 'metric'].includes(s.units as string)) s.units = DEFAULTS.units;
    for (const key of Object.values(UNIT_KEYS)) s[key] = unitOverride(s[key]);
    if (!['system', 'light', 'dark'].includes(s.theme as string)) s.theme = DEFAULTS.theme;
    for (const key of ['showSunMoon', 'showWeather', 'showSnotel', 'peakSunCollapsed', 'peakWeatherCollapsed', 'ascentWeatherCollapsed', 'peakCloudCollapsed', 'peakSnowCollapsed', 'enable3dMap', 'retainWaypoints', 'removeGpxTimestamps', 'fillAscentDetails', 'fillTripInfo', 'fillWildernessNights', 'fillExternalUrl', 'enableReportEditor', 'loadInstagramAutomatically', 'enableGarminInbox', 'showInboxToolbarCount', 'addReportCredit', 'enableGithubBackup', 'autoGithubBackup', 'removeGithubBackupOnDelete', 'autoSettingsBackup', 'autoFavoritesBackup', 'autoPhotoLibraryBackup', 'removeFavoriteWhenBuddyRemoved', 'betaSortDateDesc']) {
        if (typeof s[key] !== 'boolean') s[key] = defaults[key];
    }
    // SNOTEL previously shared the weather gate. Preserve legacy opt-outs
    // until the user explicitly chooses the new independent preference.
    if (typeof input.showSnotel !== 'boolean') s.showSnotel = s.showWeather;
    // One ascent-backup choice controls automatic saves. Keep the legacy field
    // consistent for older readers and imported settings.
    s.autoGithubBackup = s.enableGithubBackup;
    if (!s.enableGithubBackup) {
        s.removeGithubBackupOnDelete = false;
    }
    s.mapProviderOrder = orderedIds(s.mapProviderOrder, MAP_PROVIDERS);
    s.peakLinkOrder = orderedIds(s.peakLinkOrder, PEAK_LINK_ORDER);
    s.peakCardOrder = orderedIds(s.peakCardOrder, PEAK_CARD_ORDER);
    s.peakCardColumns = Object.fromEntries(PEAK_CARD_ORDER.map(id => [id,
        ['details', 'details-bottom'].includes(fields(input.peakCardColumns)[id] as string) ? fields(input.peakCardColumns)[id] : 'map']));
    s.mapProvidersEnabled = Array.isArray(s.mapProvidersEnabled)
        ? [...new Set(s.mapProvidersEnabled.filter(id => MAP_PROVIDERS.includes(id)))] : [...MAP_PROVIDERS];
    s.betaPeakFilterOrder = s.betaPeakFilterOrder == null ? null : orderedIds(s.betaPeakFilterOrder, PEAK_FILTER_ORDER);
    s.betaPersonalFilterOrder = s.betaPersonalFilterOrder == null ? null : orderedIds(s.betaPersonalFilterOrder, PERSONAL_FILTER_ORDER);
    s.chartDefaultSeries = chartDefaultSeries(s.chartDefaultSeries);
    s.garminCheckHours = Number.isInteger(s.garminCheckHours) && (s.garminCheckHours as number) >= BOUNDS.garminCheckHours.min && (s.garminCheckHours as number) <= BOUNDS.garminCheckHours.max ? s.garminCheckHours : DEFAULTS.garminCheckHours;
    s.garminRecentDays = Number.isInteger(s.garminRecentDays) && (s.garminRecentDays as number) >= BOUNDS.garminRecentDays.min && (s.garminRecentDays as number) <= BOUNDS.garminRecentDays.max ? s.garminRecentDays : DEFAULTS.garminRecentDays;
    s.garminActivityTypes = s.garminActivityTypes === 'all' ? 'all' : 'walking';
    s.garminHistoryStart = s.garminHistoryStart === 'all' || validCalendarDate(s.garminHistoryStart)
        ? s.garminHistoryStart : '';
    s.favoritesSource = favoritesSource(s.favoritesSource);
    s.reportEditorMode = reportEditorMode(s.reportEditorMode);
    s.reportImageWidth = reportImageWidth(s.reportImageWidth);
    s.mapRouteColor = routeColor(s.mapRouteColor);
    s.mapRouteWidth = routeWidth(s.mapRouteWidth);
    s.mapRouteCasingColor = routeCasingColor(s.mapRouteCasingColor);
    s.mapRouteCasingWidth = routeCasingWidth(s.mapRouteCasingWidth, s.mapRouteWidth as number);
    s.mapViewportWidth = viewportWidth(s.mapViewportWidth);
    s.mapViewportHeight = viewportHeight(s.mapViewportHeight);
    s.terrainCacheLimitMb = terrainCacheLimitMb(s.terrainCacheLimitMb);
    s.slopeSource = slopeSource(s.slopeSource) ?? DEFAULTS.slopeSource;
    s.peakMapPanelWidth = peakMapPanelWidth(s.peakMapPanelWidth);
    if (typeof s.rememberMapLayer !== 'boolean') s.rememberMapLayer = DEFAULTS.rememberMapLayer;
    s.rememberedAscentMaptoolkit = s.rememberMapLayer && s.rememberedAscentMaptoolkit === true;
    if (!s.rememberMapLayer || !MAP_LAYERS.has(s.mapLastLayer as string)) s.mapLastLayer = DEFAULTS.mapLastLayer;
    if (!s.rememberMapLayer || (!peakMapRaster(s.peakMapLayerFallback) && s.peakMapLayerFallback !== MAPTOOLKIT_CODE)) {
        s.peakMapLayerFallback = DEFAULTS.peakMapLayerFallback;
    }
    const beta = betaDefinitionFromSettings(s);
    s.betaTr = beta.tr;
    s.betaTrMinWords = beta.trMinWords;
    s.betaGps = beta.gps;
    s.betaLink = beta.link;
    for (const key of ['bpbPeakWeatherModelPast', 'bpbPeakWeatherModelForecast', 'bpbSummitCloudModel', 'bpbAscentWeatherModel']) {
        s[key] = typeof s[key] === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(s[key]) ? s[key] : null;
    }
    for (const [key, allowed] of Object.entries({
        bpbPeakWeatherHourlyMetric: ['code', 'temperature', 'precipitation', 'snowfall', 'wind', 'gust', 'cloud', 'freezing'],
        bpbAscentWeatherColumn: ['report', 'summary'], bpbAscentWeatherSlot: ['before', 'gps', 'after'],
    })) s[key] = allowed.includes(s[key] as string) ? s[key] : null;
    s.bpbMapOverlayOpacityV1 = s.bpbMapOverlayOpacityV1 == null ? null : mapOverlayPreferences(s.bpbMapOverlayOpacityV1);
    if (s.bpbPhotoSharedStyle != null) {
        const { color, opacity } = ToolPreferences.clean('route', { style: s.bpbPhotoSharedStyle })!.style;
        s.bpbPhotoSharedStyle = { color, opacity };
    }
    s.experimentalFeatures = cleanExperimentalChoices(s.experimentalFeatures);
    s.developmentInstall = s.developmentInstall === true;
    for (const type of ToolPreferences.TYPES) {
        const key = `bpbPhotoTool:${type}`;
        s[key] = s[key] == null ? null : ToolPreferences.clean(type, s[key]);
    }
    return s as typeof DEFAULTS;
};

function peakMapLayer(settings: typeof DEFAULTS) {
    if (!settings.rememberMapLayer) return '';
    if (settings.rememberedAscentMaptoolkit) return MAPTOOLKIT_CODE;
    return peakMapRaster(settings.mapLastLayer) ? settings.mapLastLayer : settings.peakMapLayerFallback;
}

const API = {
    peakMapLayer, peakMapRaster,
    customOverlay: customOverlaySchema,
    DEVICE_KEYS, TRANSFER_KEYS, PERSONAL_KEYS, PORTABLE_KEYS,
    MAP_OVERLAY_IDS,
    MAP_OVERLAY_OPACITY,
    MAP_LAND_TYPE_IDS,
    mapLandTypes,
    MAP_CARRIER_IDS,
    mapCarriers,
    mapOverlayPreferences,
    mapOverlayState,
    UNIT_KEYS,
    unitOverride,
    trackUnitsPatch,
    MAP_PROVIDERS,
    PEAK_FILTER_ORDER,
    PERSONAL_FILTER_ORDER,
    PEAK_LINK_ORDER,
    PEAK_CARD_ORDER,
    REPORT_EDITOR_MODES,
    ROUTE_STYLE,
    VIEWPORT,
    BOUNDS,
    validCalendarDate,
    DEFAULTS,
    clean,
    chartDefaultSeries,
    favoritesSource,
    reportEditorMode,
    betaDefinitionFromSettings,
    routeColor,
    routeWidth,
    routeStyle,
    routeStyleFromSettings,
    viewportWidth,
    viewportHeight,
    viewportSizeFromSettings,
    terrainCacheLimitMb,
    SLOPE_SOURCES,
    slopeSource,
    peakMapPanelWidth,
    reportImageWidth
};

export const settingsSchema = API;
