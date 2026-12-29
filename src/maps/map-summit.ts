// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mountain a Peakbagger map is about, wherever the map has been moved. A
// Peak page states its coordinates. An ascent page and the Full Screen maps
// name only an ID, so the native peak page supplies them, once and only while
// a layer needs them. Anything ambiguous has no summit.
import { readAscentPeak, readWeatherSummit } from '../ascent/ascent-weather-subject.ts';
import { readPeakMapContext } from '../peakbagger/peak-map-context.ts';
import { parsePeakId } from '../peakbagger/peak-page-fields.ts';
import { fetchPeakbaggerDocument } from '../peakbagger/peakbagger-request.ts';
import { createLatestRead } from '../ui/latest-read.ts';

export interface SummitPoint { latitude: number; longitude: number; }
/** Null when the map has no summit, or it could not be read. */
export type MapSummit = SummitPoint | 'loading' | null;

interface Peak { id: number; name?: string; url: string; }
export interface MapSummitOptions { document: Document; href: string; fetchImpl: typeof fetch; onChange(): void; }

export function createMapSummit({ document: doc, href, fetchImpl, onChange }: MapSummitOptions) {
    const page = new URL(href), reads = createLatestRead(), path = page.pathname;
    const context = /\/peak\.aspx$/i.test(path) ? readPeakMapContext(doc, href) : null;
    let summit: MapSummit = context && { latitude: context.lat, longitude: context.lon }, tried = false;

    const read = async (url: string, signal: AbortSignal) => {
        const response = await fetchPeakbaggerDocument(url, { kind: 'html', fetchFn: fetchImpl, signal, init: { referrerPolicy: 'no-referrer' } });
        return response.kind === 'ok' ? response : null;
    };
    async function findPeak(signal: AbortSignal): Promise<Peak | null> {
        if (/\/climber\/ascent\.aspx$/i.test(path)) return readAscentPeak(doc, href);
        if (!/\/(?:big|master)map\.aspx$/i.test(path)) return null;
        // `d` is an ascent on a single-track map and a peak on the others.
        const type = page.searchParams.get('t')?.toUpperCase(), id = parsePeakId(page.searchParams.get('d'));
        if (id === null) return null;
        if (type === 'P' || type === 'G') return { id, url: new URL(`/peak.aspx?pid=${id}`, page).href };
        if (type !== 'A' || id < 0) return null;
        const ascent = await read(new URL(`/climber/ascent.aspx?aid=${id}`, page).href, signal);
        return ascent && readAscentPeak(ascent.document, ascent.url);
    }
    async function load() {
        const current = reads.start(); tried = true;
        let found: SummitPoint | null = null;
        try {
            const peak = await findPeak(current.signal), response = peak && await read(peak.url, current.signal);
            if (response) {
                const { latitude, longitude } = readWeatherSummit(response.document, { peak: peak! }, response.url);
                found = { latitude, longitude };
            }
        } catch { /* The map center is rated instead, and named as such. */ }
        if (!current.isCurrent()) return;
        current.finish(); summit = found; onChange();
    }
    const known = () => summit !== null && summit !== 'loading';
    const cancel = () => { reads.cancel(); if (!known()) { summit = null; tried = false; } };
    return {
        read: () => summit,
        /** Reads while wanted; turning the layer off and on tries again. */
        update(wanted: boolean) {
            if (!wanted) cancel();
            else if (!known() && !tried) { summit = 'loading'; void load(); }
        },
        cancel,
    };
}
