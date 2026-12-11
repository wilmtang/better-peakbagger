// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { reduceTrackAsync, type TrackPoint } from '../capture/capture-core.ts';
import { MAX_GPX_BYTES, MAX_GPX_TEXT_CHARS } from '../capture/capture-resource-limits.ts';
import { MAX_UPLOAD_POINTS } from '../capture/upload-limits.ts';
import { gpxMetrics } from './gpx-metrics.ts';
import { gpxParse } from './gpx-parse.ts';

export class AttachmentReductionError extends Error {}

interface AttachmentOptions {
    removeTimestamps: boolean;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}

// XML's byte-order mark takes precedence over its optional encoding declaration.
// Files written by older GPS tools can contain waypoint names outside UTF-8.
function decodeXml(bytes: Uint8Array) {
    const prefix = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    let encoding = 'utf-8';
    if (prefix.startsWith('\xff\xfe') || prefix.startsWith('<\0')) encoding = 'utf-16le';
    else if (prefix.startsWith('\xfe\xff') || prefix.startsWith('\0<')) encoding = 'utf-16be';
    else if (!prefix.startsWith('\xef\xbb\xbf')) {
        encoding = /^<\?xml\s+[^?]*?\bencoding\s*=\s*["']([\w.-]+)["']/i.exec(prefix)?.[1] || 'utf-8';
    }
    try {
        return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
        throw Object.assign(new Error('Save the GPX as UTF-8, then choose it again.'), { code: 'gpx-encoding' });
    }
}

// Native attachments preserve the user's XML, including metadata on retained
// points. Only the geometry selection is shared with the capture pipeline.
export async function prepareGpxAttachment(file: File, { removeTimestamps, signal, isCurrent }: AttachmentOptions) {
    // Even an empty <wpt/> takes six bytes. Small native attachments can stay
    // byte-for-byte original without a read when no timestamp edit is needed.
    if (!removeTimestamps && file.size < (MAX_UPLOAD_POINTS + 1) * '<wpt/>'.length) return file;

    const assertCurrent = () => {
        if (signal?.aborted || isCurrent?.() === false) throw new DOMException('GPX preparation cancelled.', 'AbortError');
    };
    if (file.size > MAX_GPX_BYTES) throw Object.assign(new Error('GPX is too large.'), { code: 'gpx-too-large' });
    const buffer = await file.arrayBuffer();
    assertCurrent();
    const text = decodeXml(new Uint8Array(buffer));
    if (text.length > MAX_GPX_TEXT_CHARS) throw Object.assign(new Error('GPX is too large.'), { code: 'gpx-too-large' });
    gpxParse.preflightGpxStructure(text);
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const root = xml.documentElement;
    if (xml.getElementsByTagNameNS('*', 'parsererror').length || root?.localName !== 'gpx' || xml.doctype) {
        if (!removeTimestamps) return file; // Peakbagger owns native validation of an unmodified file.
        throw new Error('The GPX file contains invalid XML.');
    }
    const children = (parent: Element, name: string) => Array.from(parent.children)
        .filter(child => child.localName === name && child.namespaceURI === root.namespaceURI);
    const waypoints = children(root, 'wpt').length;
    const segments = children(root, 'trk').flatMap(track => children(track, 'trkseg'))
        .map(segment => children(segment, 'trkpt'));
    const total = segments.reduce((count, segment) => count + segment.length, waypoints);

    if (total > MAX_UPLOAD_POINTS) {
        const budget = MAX_UPLOAD_POINTS - waypoints;
        const points = segments.map(segment => segment.map((node): TrackPoint => {
            const point = gpxParse.parseTrackPoint(node);
            if (point.lat === null || point.lon === null || !gpxMetrics.isValidCoordinate(point.lat, point.lon)) {
                throw new AttachmentReductionError('A track point has invalid coordinates. Correct the GPX before attaching it.');
            }
            return { lat: point.lat, lon: point.lon, ele: point.ele, time: point.time };
        }));
        let lastYield = performance.now();
        const checkpoint = async () => {
            if (performance.now() - lastYield >= 8) {
                await new Promise(resolve => setTimeout(resolve, 0));
                lastYield = performance.now();
            }
            assertCurrent();
        };
        let reduced;
        try {
            reduced = await reduceTrackAsync(points, [], budget, { checkpoint });
        } catch (error) {
            if ((error as { code?: string }).code === 'mandatory-point-overflow') {
                throw new AttachmentReductionError('The waypoints and protected track points exceed Peakbagger’s 3,000-point limit. Remove some waypoints or split the GPX before attaching it.');
            }
            throw error;
        }
        for (const [i, segment] of segments.entries()) {
            const retained = new Set(reduced.segments[i]);
            for (const [j, node] of segment.entries()) {
                if (!retained.has(points[i][j])) node.remove();
                if (j % 256 === 0) await checkpoint();
            }
        }
    } else if (!removeTimestamps) return file;

    // Includes metadata, routes, waypoints, tracks, and extension timestamps.
    if (removeTimestamps) {
        for (const node of Array.from(xml.getElementsByTagNameNS('*', 'time'))) node.remove();
    }
    return new File([new XMLSerializer().serializeToString(xml)], file.name, {
        type: file.type || 'application/gpx+xml', lastModified: file.lastModified,
    });
}
