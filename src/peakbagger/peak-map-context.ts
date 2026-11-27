// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one definition of "this Peak page's embedded map belongs to this peak":
// an iframe#Gmap plus a BigMap link of type P whose `d` matches the page pid
// and whose center and zoom are in range. peak-map.ts (3D), map-layers.ts
// (coordinate search target) and the coordinate search view all gate on it.

import { isPeakbaggerPageOrigin } from './peakbagger-origin.ts';

export interface PeakMapContext {
    readonly iframe: HTMLIFrameElement;
    readonly pid: number;
    readonly lat: number;
    readonly lon: number;
    readonly zoom: number;
}

export function readPeakMapContext(doc: Document, href: string = doc.location?.href ?? ''): PeakMapContext | null {
    const iframe = doc.querySelector<HTMLIFrameElement>('iframe#Gmap');
    if (!iframe || !iframe.parentNode) return null;
    let page: URL;
    try { page = new URL(href); } catch { return null; }
    const fullMapLink = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]')).find(link => {
        try {
            const url = new URL(link.href, page.href);
            return (url.origin === page.origin || isPeakbaggerPageOrigin(url.origin))
                && /\/map\/bigmap\.aspx$/i.test(url.pathname)
                && (url.searchParams.get('t') || '').toUpperCase() === 'P';
        } catch { return false; }
    });
    if (!fullMapLink) return null;
    let mapUrl: URL;
    try { mapUrl = new URL(fullMapLink.href, page.href); } catch { return null; }
    const finiteParam = (name: string) => {
        const raw = mapUrl.searchParams.get(name);
        return raw !== null && raw.trim() !== '' ? Number(raw) : NaN;
    };
    const lat = finiteParam('cy'), lon = finiteParam('cx'), zoom = finiteParam('z');
    const pid = Number(page.searchParams.get('pid'));
    const mapPid = Number(mapUrl.searchParams.get('d'));
    if (!Number.isFinite(lat) || Math.abs(lat) > 85.0511287
        || !Number.isFinite(lon) || Math.abs(lon) > 180
        || !Number.isFinite(zoom) || zoom < 0 || zoom > 19
        || !Number.isInteger(pid) || pid === 0 || Math.abs(pid) > 1e9
        || !Number.isInteger(mapPid) || mapPid !== pid) return null;
    return { iframe, pid, lat, lon, zoom };
}
