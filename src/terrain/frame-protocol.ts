// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Validation of everything the Peakbagger page sends the 3D frame. The page is
// cross-origin and untrusted: routes, focus, style, basemaps, attribution and
// peaks are rebuilt here from bounded, typed fields. Pure apart from the
// parent origin, which the frame learns at init.

import { MAX_MAP_ROUTE_POINTS, MAX_MAP_ROUTE_SEGMENTS } from '../gpx/map-route-limits.ts';
import { settingsSchema } from '../settings/settings-schema.ts';

const MAX_ROUTE_POINTS = MAX_MAP_ROUTE_POINTS;
const MAX_ROUTE_SEGMENTS = MAX_MAP_ROUTE_SEGMENTS;
export const MAX_MERCATOR_LAT = 85.0511287;
const MAX_BASEMAP_URL_LENGTH = 2048;
const MAX_BASEMAP_ATTRIBUTION_LENGTH = 600;

export interface TerrainDrape {
    name: string; tiles: string[]; tileSize: number; minzoom: number; maxzoom: number; scheme: 'xyz' | 'tms';
    attribution: string; thriftyLod: boolean;
}
interface PeakProperties { id: number; name: string; state: string; }
export interface PeakFeature { type: 'Feature'; geometry: { type: 'Point'; coordinates: [number, number] }; properties: PeakProperties; }

export interface FrameProtocolOptions {
    parentOrigin(): string | null;
    peaks: { maxCount: number; states: Record<string, unknown>; fallbackState: string };
}

export function createFrameProtocol({ parentOrigin, peaks }: FrameProtocolOptions) {
    const validateRoute = (segments: unknown, colors: unknown, links: unknown, tracks: unknown) => {
        if (!Array.isArray(segments) || !segments.length || segments.length > MAX_ROUTE_SEGMENTS) return null;
        const colorList = Array.isArray(colors) ? colors : [];
        const linkList = Array.isArray(links) ? links : [];
        const trackList = Array.isArray(tracks) ? tracks : [];
        const hexColor = (value: unknown) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
        const trackId = (value: unknown) =>
            Number.isInteger(value) && (value as number) >= 0 && (value as number) < MAX_ROUTE_SEGMENTS ? value : null;
        const cleanLink = (value: unknown) => {
            if (!value || typeof value !== 'object') return null;
            const { id, label } = value as { id?: unknown; label?: unknown };
            if (!Number.isInteger(id) || (id as number) <= 0 || (id as number) > 1e9
                || typeof label !== 'string' || !label || label.length > 200
                || /[\u0000-\u001f\u007f]/.test(label)) return null;
            return { id, label };
        };

        let pointCount = 0;
        let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
        const features = [];
        let hasFeatureColors = false;
        // Hover identity is all-or-nothing: a route whose segments are only
        // partly attributed would highlight part of a track, which reads as a
        // rendering fault rather than a hover.
        let hasTrackIds = true;

        for (let index = 0; index < segments.length; index++) {
            const segment = segments[index];
            if (!Array.isArray(segment) || segment.length < 2) return null;
            const converted = [];
            for (const point of segment) {
                if (!Array.isArray(point) || point.length !== 2) return null;
                const [lat, lon] = point;
                if (!Number.isFinite(lat) || !Number.isFinite(lon)
                    || Math.abs(lat) > MAX_MERCATOR_LAT || Math.abs(lon) > 180) return null;

                converted.push([lon, lat]);
                minLat = Math.min(minLat, lat);
                minLon = Math.min(minLon, lon);
                maxLat = Math.max(maxLat, lat);
                maxLon = Math.max(maxLon, lon);
                pointCount++;
                if (pointCount > MAX_ROUTE_POINTS) return null;
            }
            const color = hexColor(colorList[index]);
            const link = cleanLink(linkList[index]);
            const track = trackId(trackList[index]);
            if (color) hasFeatureColors = true;
            if (track === null) hasTrackIds = false;
            features.push({
                type: 'Feature',
                properties: {
                    ...(color ? { color } : {}),
                    ...(track === null ? {} : { track }),
                    ...(link ? { ascentId: link.id, label: link.label } : {})
                },
                geometry: { type: 'LineString', coordinates: converted }
            });
        }

        if (maxLon - minLon >= 180) return null;

        return {
            geojson: { type: 'FeatureCollection', features },
            bounds: [[minLon, minLat], [maxLon, maxLat]],
            hasFeatureColors,
            hasTrackIds
        };
    };

    const validateFocus = (value: unknown, requestedZoom: unknown) => {
        if (!Array.isArray(value) || value.length !== 2) return null;
        const [lat, lon] = value;
        if (!Number.isFinite(lat) || Math.abs(lat) > MAX_MERCATOR_LAT
            || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
        const zoom = Number.isFinite(requestedZoom) && (requestedZoom as number) >= 0 && (requestedZoom as number) <= 18
            ? requestedZoom
            : 13;
        return { center: [lon, lat], zoom };
    };

    // The host page is cross-origin to this frame, so its style is untrusted;
    // the shared schema keeps this check identical to the page-world and
    // storage-side ones.
    const validateStyle = (style: unknown) => settingsSchema.routeStyle(style);

    const isPublicHostname = (hostname: string) => {
        const host = hostname.toLowerCase();
        if (!host || host === 'localhost' || host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
        if (['.localhost', '.local', '.internal', '.test', '.invalid'].some(suffix => host.endsWith(suffix))) return false;
        return host.includes('.');
    };

    const validateRemoteUrl = (value: unknown, allowTemplate = false) => {
        if (typeof value !== 'string' || !value || value.length > MAX_BASEMAP_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) return null;
        if (allowTemplate && !/^https?:\/\//i.test(value)) return null;

        let parsed;
        try { parsed = new URL(value, parentOrigin() || undefined); } catch (error) { return null; }
        if (parsed.username || parsed.password || parsed.hash) return null;

        const samePeakbaggerOrigin = parsed.origin === parentOrigin();
        if (parsed.protocol !== 'https:' && !samePeakbaggerOrigin) return null;
        if (!samePeakbaggerOrigin && (!isPublicHostname(parsed.hostname) || (parsed.port && parsed.port !== '443'))) return null;

        if (allowTemplate) {
            const tokens = Array.from(value.matchAll(/\{([^{}]+)\}/g), match => match[1]);
            if (!['z', 'x', 'y'].every(token => tokens.includes(token))
                || tokens.some(token => !['z', 'x', 'y'].includes(token))) return null;
        }
        return allowTemplate ? value : parsed.href;
    };

    const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character: string) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    } as Record<string, string>)[character]!);

    const sanitizeAttribution = (value: unknown) => {
        if (typeof value !== 'string' || value.length > MAX_BASEMAP_ATTRIBUTION_LENGTH) return '';
        const parsed = new DOMParser().parseFromString(value, 'text/html');

        const serialize = (input: Node): string => {
            const node = input as Element;
            if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent || '');
            if (node.nodeType === Node.ELEMENT_NODE && ['SCRIPT', 'STYLE'].includes(node.tagName)) return '';
            const children = Array.from(node.childNodes || [], serialize).join('');
            if (node.nodeType !== Node.ELEMENT_NODE || node.tagName !== 'A') return children;
            const href = validateRemoteUrl(node.getAttribute('href'));
            return href
                ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${children}</a>`
                : children;
        };

        return Array.from(parsed.body.childNodes, serialize).join('').trim();
    };

    const validateBasemap = (input: unknown): TerrainDrape | null => {
        const value = input as Partial<TerrainDrape> | null | undefined;
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const name = typeof value.name === 'string' ? value.name.trim() : '';
        const tileUrl = Array.isArray(value.tiles) && value.tiles.length === 1
            ? validateRemoteUrl(value.tiles[0], true)
            : null;
        if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name) || !tileUrl) return null;

        const integer = (candidate: unknown, min: number, max: number, fallback: number) =>
            Number.isInteger(candidate) && (candidate as number) >= min && (candidate as number) <= max ? candidate as number : fallback;
        const minzoom = integer(value.minzoom, 0, 22, 0);
        const maxzoom = integer(value.maxzoom, minzoom, 24, Math.max(minzoom, 19));
        return {
            name,
            tiles: [tileUrl],
            tileSize: value.tileSize === 512 ? 512 : 256,
            minzoom,
            maxzoom,
            scheme: value.scheme === 'tms' ? 'tms' : 'xyz',
            thriftyLod: value.thriftyLod === true,
            attribution: sanitizeAttribution(value.attribution)
        };
    };

    // All-or-nothing like validateRoute: one malformed row drops the batch.
    const validatePeaks = (value: unknown): PeakFeature[] | null => {
        if (!Array.isArray(value) || value.length > peaks.maxCount) return null;
        const features: PeakFeature[] = [];
        for (const peak of value) {
            if (!peak || typeof peak !== 'object') return null;
            const { id, name, lat, lon, state } = peak;
            if (!Number.isInteger(id) || id === 0 || Math.abs(id) > 1e9) return null;
            if (typeof name !== 'string' || !name || name.length > 120
                || /[\u0000-\u001f\u007f]/.test(name)) return null;
            if (!Number.isFinite(lat) || Math.abs(lat) > MAX_MERCATOR_LAT
                || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
            features.push({
                type: 'Feature',
                properties: {
                    id,
                    name,
                    state: Object.hasOwn(peaks.states, state) ? state : peaks.fallbackState
                },
                geometry: { type: 'Point', coordinates: [lon, lat] }
            });
        }
        return features;
    };

    return { validateRoute, validateFocus, validateStyle, validateRemoteUrl, sanitizeAttribution, validateBasemap, validatePeaks };
}
