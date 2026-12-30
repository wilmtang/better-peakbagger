// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { forecastCoverage } from '../avalanche/forecast-coverage.ts';
import { CANADIAN_LAND_CLASSES, landCoverage, bcLandTileUrl, albertaLandTileUrl, intersectsWrapped, regionCoverage, US_REGIONS, US_TERRITORY_BOUNDS } from './canadian-land.ts';
import { SNOW_DEPTH_SERVICE, SNOW_DEPTH_BOUNDS } from './snow-depth.ts';
import { cellCoverage, cellStatusText, CELL_SOURCE, type CellFailures } from './cell-coverage.ts';
import { SENTINEL_LATITUDES } from './sentinel-core.ts';
import { stravaGroupNames } from './strava-sports.ts';
import { STRAVA_ATTRIBUTION, STRAVA_REASONS, type StravaReason } from './strava-heatmap.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';

export const OVERLAY_MIN_ZOOM = 8;
export const SLOPE_MIN_ZOOM = 11;
export const OVERLAY_MAX_TILE_ZOOM = 15; // Slope and public lands. Closer views enlarge these tiles.
export const SLOPE_LEGEND = 'Clear areas may be below 20°, missing data or still loading. Neither source predicts avalanches.';
// The two providers a person can choose for slope shading. Endpoints stay fixed
// constants; a setting or message only ever selects a key here.
export const SLOPE_PROVIDERS: Readonly<Record<SlopeProvider, { name: string; url: string }>> = Object.freeze({
    aws: { name: 'AWS Terrain Tiles', url: 'https://registry.opendata.aws/terrain-tiles/' },
    usgs: { name: 'USGS 3DEP', url: 'https://www.usgs.gov/3d-elevation-program' },
});
export type SlopeStatusKind = 'loading' | 'partial' | 'failed' | 'busy';
export const SLOPE_SOURCE_FAILED = 'Couldn’t read your slope source. Try again.';
export const SLOPE_SETTINGS_FAILED = 'Couldn’t open Settings. Open Settings → Map & GPX chart → Map controls.';
export const slopeStatusText = (source: SlopeProvider, kind: SlopeStatusKind) => {
    const { name } = SLOPE_PROVIDERS[source];
    return kind === 'loading' ? `Loading ${name}…` : kind === 'partial' ? `Some ${name} shading couldn’t load. Available shading is still shown.`
        : kind === 'busy' ? `${name} is busy. Try again later.` : `${name} couldn’t load. Try again.`;
};
export interface OverlayTile { z: number; x: number; y: number; }
interface RasterActivity {
    pending?: boolean; error?: boolean; partial?: boolean; permission?: boolean;
    retryAt?: number; providerCooldowns?: Record<string, number>; reason?: StravaReason; failedSports?: string[];
    carriers?: CellFailures;
}
export const US_LAND_SERVICE = 'https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/PAD_US_4_1/MapServer';
const SNOW_REGIONS = ['ak', 'az', 'ca', 'co', 'id', 'mt', 'nm', 'nv', 'or', 'sd', 'ut', 'wa', 'wy'].map(state => `us_${state}`);
// 3DEP includes lower-resolution Canada/Mexico/Central America/Caribbean data.
// These are conservative service envelopes, not a promise of data per pixel.
const SLOPE_BOUNDS = [[-180, 5, -50, 84], [172, 50, 180, 55], [-161, 18, -154, 23], ...US_TERRITORY_BOUNDS];
export const slopePointCovered = ({ longitude, latitude }: { longitude: number; latitude: number }) => {
    const lon = longitude === 180 ? -180 : longitude;
    return SLOPE_BOUNDS.some(([west, south, east, north]) =>
        lon >= west && lon <= east && latitude >= south && latitude <= north);
};
export function mapOverlayCoverage(value: unknown) {
    const bounds = overlayBounds(value); if (!bounds) return null; // Unknown is not evidence of no coverage.
    const longitudePadding = 0.55 / Math.max(0.08, Math.cos(Math.max(Math.abs(bounds[1]), Math.abs(bounds[3])) * Math.PI / 180));
    return {
        wildfire: regionCoverage(bounds, US_REGIONS),
        cell: cellCoverage(bounds),
        avalanche: forecastCoverage(bounds),
        sentinel: bounds[3] >= SENTINEL_LATITUDES[0] && bounds[1] <= SENTINEL_LATITUDES[1],
        snow: intersectsWrapped(bounds, [SNOW_DEPTH_BOUNDS]),
        slope: intersectsWrapped(bounds, SLOPE_BOUNDS),
        land: landCoverage(bounds).length > 0,
        // Preserve nearby discovery across state/country borders within 50 km.
        snotel: regionCoverage(bounds, SNOW_REGIONS, 0.55, longitudePadding),
        strava: true, // Worldwide. A quiet area is an answer, not missing coverage.
    };
}

// The local AWS shader, the USGS export and the legend share these limits.
export const SLOPE_BANDS = Object.freeze([
    { from: 20, to: 30, color: [245, 220, 76] },
    { from: 30, to: 35, color: [240, 151, 48] },
    { from: 35, to: 40, color: [218, 67, 51] },
    { from: 40, to: 45, color: [151, 51, 126] },
    { from: 45, to: 91, color: [70, 45, 112] },
]);
export const SLOPE_RULE = {
    rasterFunction: 'Colormap', rasterFunctionArguments: {
        Colormap: SLOPE_BANDS.map((band, i) => [i + 1, ...band.color]),
        Raster: { rasterFunction: 'Remap', rasterFunctionArguments: {
            InputRanges: SLOPE_BANDS.flatMap(band => [band.from, band.to]),
            OutputValues: SLOPE_BANDS.map((_, i) => i + 1), AllowUnmatched: false,
            // Without a float output the service rounds to whole degrees first,
            // and every band starts half a degree early.
            Raster: { rasterFunction: 'Slope Degrees', outputPixelType: 'F32' },
        } },
    },
};
export const LAND_CLASSES = Object.freeze([
    { value: 'BLM', label: 'BLM', color: [230, 159, 0] },
    { value: 'USFS', label: 'USFS', color: [0, 114, 178] },
    { value: 'FED', label: 'Other federal', color: [145, 145, 145] },
    { value: 'STAT', label: 'State', color: [151, 132, 166] },
    { value: 'LOC', label: 'Local', color: [174, 133, 150] },
    { value: 'DIST', label: 'District', color: [174, 133, 150] },
    { value: 'TRIB', label: 'Tribal', color: [105, 151, 131] },
]);
const landAgencies = LAND_CLASSES.filter(category => ['BLM', 'USFS'].includes(category.value));
const symbol = (color: number[]) => ({ type: 'esriSFS', style: 'esriSFSSolid', color: [...color, 255],
    outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [...color, 255], width: 0.6 } });
export const LAND_RENDERER = { type: 'uniqueValue', field1: 'Own_Type',
    defaultSymbol: { type: 'esriSFS', style: 'esriSFSNull', outline: null },
    uniqueValueInfos: LAND_CLASSES.filter(category => !landAgencies.includes(category)).map(category => ({ value: category.value, label: category.label, symbol: symbol(category.color) })) };
// The provider rejects the compound SQL exclusion formerly used here. A
// manager renderer excludes the agencies without changing which fee owners
// are drawn, including federal parcels with unknown or null managers.
const federalRenderer = { type: 'uniqueValue', field1: 'Mang_Name',
    defaultSymbol: symbol(LAND_CLASSES.find(category => category.value === 'FED')!.color),
    uniqueValueInfos: landAgencies.map(category => ({ value: category.value, symbol: LAND_RENDERER.defaultSymbol })) };

export const OVERLAY_ATTRIBUTION = {
    cell: `<a href="${CELL_SOURCE}">FCC LTE coverage, 2021</a> · US Forest Service`,
    strava: STRAVA_ATTRIBUTION,
    snow: '<a href="https://www.nohrsc.noaa.gov/nsa/">NOAA NOHRSC</a>',
    land: '<a href="https://www.usgs.gov/programs/gap-analysis-project/science/pad-us-data-overview">USGS PAD-US 4.1</a> · <a href="https://catalogue.data.gov.bc.ca/dataset/parcelmap-bc-parcel-fabric">ParcelMap BC</a> · <a href="https://geospatial.alberta.ca/arcgis/rest/services/Hosted/Land_use_owndership_NN_project/FeatureServer/10">Alberta Crown parcels</a>',
};
export const overlayAttribution = (id: string, slope: SlopeProvider | null) => id === 'slope'
    ? slope ? `<a href="${SLOPE_PROVIDERS[slope].url}">${SLOPE_PROVIDERS[slope].name}</a>` : ''
    : OVERLAY_ATTRIBUTION[id as keyof typeof OVERLAY_ATTRIBUTION];
/** What a raster row says while its first tiles are on their way. */
export const rasterLoadingText = (id: string, slope: SlopeProvider | null) => id === 'land' ? 'Loading public lands' : id === 'snow' ? 'Loading snow depth'
    : id === 'cell' ? cellStatusText({ pending: true }) : id === 'strava' ? 'Loading Strava activity' : slope ? slopeStatusText(slope, 'loading') : '';
/** Whether a raster row offers Retry. No retry gets Strava into a private window. */
export const offersRetry = (activity: { error?: boolean; pending?: boolean; reason?: StravaReason }, offered: unknown): boolean =>
    activity.error ? activity.reason !== 'strava-private-window' : activity.pending === true && offered === true;
/** Whether the action opens Strava's heatmap page, because Retry alone cannot help.
 *  A reload keeps the answer, so the action does not change under the pointer. */
export const needsStravaPage = (activity: { error?: boolean; pending?: boolean; reason?: StravaReason; retryAt?: number }, needed: unknown): boolean =>
    activity.error ? activity.reason === 'strava-sign-in-required' && !activity.retryAt : activity.pending === true && needed === true;
export const STRAVA_BUSY = 'Strava is busy. Try again later.';
export function rasterTileStatus(id: string, activity: RasterActivity, slope: SlopeProvider | null = null) {
    const land = id === 'land';
    if (id === 'cell') return { pending: activity.pending, error: activity.error, partial: activity.partial === true, permission: false, retryAt: 0, message: cellStatusText(activity) };
    if (id === 'slope') return { pending: activity.pending, error: activity.error, partial: activity.partial === true, permission: false, retryAt: 0,
        message: slope && (activity.error || activity.pending)
            ? slopeStatusText(slope, activity.error ? activity.partial ? 'partial' : 'failed' : 'loading') : '' };
    if (id === 'strava') return { pending: activity.pending, error: activity.error, partial: activity.partial === true,
        permission: activity.permission === true, retryAt: activity.retryAt || 0, failedSports: activity.failedSports ?? [],
        message: activity.reason ? STRAVA_REASONS[activity.reason] : activity.retryAt ? STRAVA_BUSY
            : activity.error ? activity.partial ? `${['Some', stravaGroupNames(activity.failedSports ?? []), 'activity'].filter(Boolean).join(' ')} couldn’t load. The rest is still shown.` : 'Strava’s heatmap couldn’t load. Try again.'
                : activity.pending ? rasterLoadingText(id, slope) : '' };
    return { pending: activity.pending, error: activity.error, partial: activity.partial === true,
        permission: land && activity.permission === true, retryAt: land ? activity.retryAt || 0 : 0,
        ...(land ? { providerCooldowns: activity.providerCooldowns || {} } : {}),
        message: activity.permission ? activity.partial ? 'BC maps need access. Other land coverage is shown.' : 'Allow BC parcel maps.'
            : activity.error ? activity.partial ? land ? 'Some land coverage couldn’t load. Available coverage is shown.' : 'Some snow tiles couldn’t load. Available depth is still shown.'
                : land ? 'Land coverage couldn’t load. Try again.' : 'Snow depth couldn’t load. Try again.'
                : activity.pending ? land ? 'Loading public lands' : 'Loading snow depth' : '' };
}
export function tileBounds({ z, x, y }: OverlayTile) {
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > 24 || y < 0 || y >= 2 ** z) throw new Error('Invalid overlay tile.');
    const n = 2 ** z, wrapped = (x % n + n) % n, span = 40075016.68557849 / n;
    return [-20037508.342789244 + wrapped * span, 20037508.342789244 - (y + 1) * span,
        -20037508.342789244 + (wrapped + 1) * span, 20037508.342789244 - y * span];
}
export function overlayTileUrl(id: string, coordinates: OverlayTile, landTypes?: unknown) {
    const bbox = tileBounds(coordinates).join(',');
    let url;
    const params: Record<string, string> = { bbox, bboxSR: '3857', imageSR: '3857', size: '256,256', format: 'png32', f: 'image' };
    if (id === 'snow') {
        url = new URL(`${SNOW_DEPTH_SERVICE}/export`);
        params.transparent = 'true';
        params.layers = 'show:3'; // REST layer 3 is depth; layer 7 is SWE.
    } else if (id === 'slope') {
        url = new URL('https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage');
        params.renderingRule = JSON.stringify(SLOPE_RULE);
        params.interpolation = 'RSP_NearestNeighbor';
    } else if (id === 'land') {
        const selected = Schema.mapLandTypes(landTypes);
        const owners = LAND_CLASSES.filter(category => category.value !== 'FED' && !landAgencies.includes(category) && selected.includes(category.value === 'DIST' ? 'LOC' : category.value));
        url = new URL(`${US_LAND_SERVICE}/export`);
        params.transparent = 'true';
        // ArcGIS draws the first layer on top. All passes are one opaque image;
        // the map engine applies the user's opacity once, after composition.
        // Fee ownership plus manager avoids treating designation boundaries or
        // holdings managed by another agency as BLM/USFS-managed land.
        params.dynamicLayers = JSON.stringify([
            ...landAgencies.filter(category => selected.includes(category.value)).map((category, index) => ({ id: index + 1, source: { type: 'mapLayer', mapLayerId: 0 },
                definitionExpression: `Own_Type = 'FED' AND Mang_Name = '${category.value}'`,
                drawingInfo: { renderer: { type: 'simple', symbol: symbol(category.color) } } })),
            ...(selected.includes('FED') ? [{ id: 3, source: { type: 'mapLayer', mapLayerId: 0 },
                definitionExpression: "Own_Type = 'FED'", drawingInfo: { renderer: federalRenderer } }] : []),
            { id: 0, source: { type: 'mapLayer', mapLayerId: 0 },
                definitionExpression: owners.length ? `Own_Type IN (${owners.map(item => `'${item.value}'`).join(',')})` : '1=0',
                drawingInfo: { renderer: { ...LAND_RENDERER, uniqueValueInfos: LAND_RENDERER.uniqueValueInfos.filter(item => owners.some(owner => owner.value === item.value)) } } },
        ]);
    } else throw new Error('Unknown overlay.');
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    return url.href;
}

export function publicLandTileSources(coordinates: OverlayTile, landTypes?: unknown) {
    const bbox = tileBounds(coordinates), longitude = (value: number) => value / 20037508.342789244 * 180;
    const latitude = (value: number) => Math.atan(Math.sinh(value / 6378137)) * 180 / Math.PI;
    const geographic = [longitude(bbox[0]), latitude(bbox[1]), longitude(bbox[2]), latitude(bbox[3])];
    const selected = Schema.mapLandTypes(landTypes);
    const coverage = landCoverage(geographic).filter(provider => (provider === 'us' ? LAND_CLASSES : provider === 'bc' ? CANADIAN_LAND_CLASSES
        : CANADIAN_LAND_CLASSES.filter(item => ['CROWN', 'LOC'].includes(item.value))).some(item => selected.includes(item.value === 'DIST' ? 'LOC' : item.value)));
    return coverage.map(provider => ({ provider, bbox, kind: provider === 'ab' ? 'parcels' : 'raster',
        url: provider === 'us' ? overlayTileUrl('land', coordinates, selected) : provider === 'bc' ? bcLandTileUrl(bbox, selected) : albertaLandTileUrl(bbox, 0, selected) }));
}
export function publicLandInfo(bounds: number[] | null, { includeBC = true } = {}) {
    const coverage = landCoverage(bounds).filter(provider => includeBC || provider !== 'bc'), us = coverage.includes('us'), bc = coverage.includes('bc'), ab = coverage.includes('ab');
    const classes = [...(us ? LAND_CLASSES.filter(item => item.value !== 'DIST') : []),
        ...CANADIAN_LAND_CLASSES.filter(item => (bc || ab && ['CROWN', 'LOC'].includes(item.value)) && (!us || !['FED', 'LOC'].includes(item.value)))];
    const names = [us && 'US PAD-US', bc && 'BC parcel records', ab && 'SW Alberta parcels'].filter(Boolean);
    return { legend: `${names.join(' · ') || 'No public-land coverage here'}. ${bc || ab ? 'Canadian coverage is partial. ' : ''}Clear areas are unknown. Ownership does not grant camping permission. Check local access and camping rules.`,
        uncovered: coverage.length === 0,
        legendEntries: classes.map(item => ({ value: item.value, label: item.value === 'LOC' && us ? 'Local / district' : item.label, color: `rgb(${item.color.join(',')})` })),
        guidanceKeys: [us && 'blm', bc && 'bc', ab && 'ab'].filter((value): value is string => typeof value === 'string') };
}

// Accept only a small geographic view, never a provider URL or an arbitrary query.
export function overlayBounds(value: unknown): number[] | null {
    if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return null;
    const [west, south, east, north] = value;
    let width = east - west; if (width < 0) width += 360;
    if (south < -85.1 || north > 85.1 || south >= north || width <= 0 || width > 360 || Math.abs(west) > 1080 || Math.abs(east) > 1080) return null;
    return [west, south, west + width, north];
}
export function viewportStations<T extends { latitude: number; longitude: number }>(stations: T[], bounds: number[] | null | undefined) {
    if (!bounds || !overlayBounds(bounds)) return [];
    const [west, south, east, north] = bounds;
    return stations.filter(station => {
        const longitude = station.longitude + Math.ceil((west - station.longitude) / 360) * 360;
        return station.latitude >= south && station.latitude <= north && longitude >= west && longitude <= east;
    });
}
