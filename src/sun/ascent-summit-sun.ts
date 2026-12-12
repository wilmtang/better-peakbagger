// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — Sun & Moon for a saved ascent without a GPS track.
//
// The GPX Analyzer owns the calculator whenever a track is attached and hands
// this module its page settings client only when there is none. The subject is
// then the summit: the strict ascent reader shared with the weather archive
// identifies one peak and a complete ascent date, and the native peak page
// supplies its coordinates. Like an untimed GPX point, the date stays fixed and
// the time is a labelled preview, initially noon. An ambiguous page gets no
// calculator.

import { readWeatherSubject, readWeatherSummit } from '../ascent/ascent-weather-subject.ts';
import { peakbaggerCloudflare } from '../peakbagger/peakbagger-cloudflare.ts';
import { peakbaggerError } from '../peakbagger/peakbagger-error.ts';
import { fetchPeakbaggerDocument } from '../peakbagger/peakbagger-request.ts';
import type { PageSettingsClient } from '../settings/page-settings-client.ts';
import { themeResolve } from '../theme/theme-resolve.ts';
import { mountainTime, type MountainZone } from '../time/mountain-time.ts';
import { createLatestRead } from '../ui/latest-read.ts';
import { pageLifecycle, type PageLifecycle } from '../ui/page-lifecycle.ts';
import { compactDate, sunCalculator as SunCalculator } from './sun-calculator.ts';
import { sunState as SunState, type SunStateSnapshot } from './sun-state.ts';

export const ASCENT_SUN_ID = 'bpb-ascent-sun';
const CONTEXT_LABEL = 'Summit';
const LOADING_MESSAGE = 'Loading the summit location…';
const LOADING_HEADER = 'Loading sunrise and sunset…';
const RETRY_LABEL = 'Try again';

type SettingsClient = Pick<PageSettingsClient, 'init' | 'confirmed' | 'get' | 'subscribe' | 'refresh' | 'dispose'>;

export interface AscentSummitSunOptions {
    pageSettings: SettingsClient;
    doc?: Document;
    pageUrl?: string;
    fetchDocument?: typeof fetchPeakbaggerDocument;
}

export interface AscentSummitSun {
    readonly element: HTMLElement;
    readonly lifecycle: PageLifecycle;
}

export async function mountAscentSummitSun({
    pageSettings,
    doc = document,
    pageUrl = location.href,
    fetchDocument = fetchPeakbaggerDocument,
}: AscentSummitSunOptions): Promise<AscentSummitSun | null> {
    if (doc.getElementById(ASCENT_SUN_ID) || peakbaggerCloudflare.isChallengeDocument(doc)) return null;
    const subject = readWeatherSubject(doc, pageUrl);
    if ('reason' in subject) return null;
    const host = subject.table.parentElement;
    if (!host) return null;
    // The preference gates a request, so wait for the bridge's own snapshot
    // rather than the defaults init() settles on when the bridge is slow.
    await pageSettings.init();
    await pageSettings.confirmed();
    const calculator = doc.getElementById(ASCENT_SUN_ID) ? null : SunCalculator.create({
        mount: host,
        mode: 'gpx',
        onMinuteChange: minute => render(sunState.setPreviewMinute(minute)),
    });
    if (!calculator) {
        pageSettings.dispose();
        return null;
    }
    const sunState = SunState.create();
    const reads = createLatestRead();
    let summit: { lat: number; lon: number; zone: MountainZone } | null = null;
    let lifecycle: PageLifecycle | null = null;
    const root = calculator.element;
    root.id = ASCENT_SUN_ID;
    root.hidden = true;

    function render(state: SunStateSnapshot): void {
        calculator?.render({ ...state, contextLabel: CONTEXT_LABEL });
    }

    // The isolated-world table split may build the summary column after this
    // mounts. Place once beside the native tables, then only ever move into
    // that column. Never re-anchor in the fallback position: the weather card
    // re-places itself there too, and two such owners would chase each other.
    const intoColumn = (): boolean => {
        const column = doc.getElementById('bpb-ascent-summary-column');
        if (!column) return false;
        if (column.lastElementChild !== root) column.append(root);
        return true;
    };
    const placement = new (doc.defaultView as unknown as typeof globalThis).MutationObserver(() => {
        if (intoColumn()) placement.disconnect();
    });
    if (!intoColumn()) {
        const tables = [...host.children].filter(node => node.matches('table'));
        (doc.getElementById('bpb-ascent-table-split') || tables.at(-1) || subject.table).after(root);
        // The split inserts its wrapper beside the native tables.
        placement.observe(host, { childList: true });
    }

    let awaitingRefresh = false;
    const enabled = () => pageSettings.get().showSunMoon;
    const applyTheme = () => calculator.setTheme(themeResolve.resolve(pageSettings.get().theme));
    const summaryText = `${compactDate(subject.date)} · ${CONTEXT_LABEL}`;

    const load = async ({ retry = false } = {}): Promise<void> => {
        if (awaitingRefresh || summit || reads.pending || !enabled() || lifecycle?.state !== 'active') return;
        const read = reads.start();
        // A retry keeps the open panel and its focused action in place.
        calculator.setUnavailable(LOADING_MESSAGE, retry
            ? { expandable: true, summaryText, headerText: LOADING_HEADER, action: { label: RETRY_LABEL, busy: true, run: () => {} } }
            : { summaryText, headerText: LOADING_HEADER });
        try {
            const response = await fetchDocument(subject.peak.url, {
                kind: 'html', signal: read.signal, init: { referrerPolicy: 'no-referrer' },
            });
            if (!read.isCurrent()) return;
            if (response.kind !== 'ok') throw peakbaggerError.exception(response.error);
            const { latitude: lat, longitude: lon } = readWeatherSummit(response.document, subject, response.url);
            const zone = mountainTime.resolve(lat, lon);
            if (!zone) throw new Error('The summit’s local time could not be determined.');
            summit = { lat, lon, zone };
            render(sunState.selectRoutePoint({ lat, lon, timeState: 'missing' }, subject.date, zone));
        } catch (error) {
            if (!read.isCurrent()) return;
            const message = error instanceof Error && error.message
                ? error.message
                : 'The summit location could not be loaded.';
            // Keep the cause openable: nothing else on this page explains it.
            calculator.setUnavailable(message, {
                expandable: true,
                summaryText: 'Summit location unavailable',
                action: { label: RETRY_LABEL, run: () => { void load({ retry: true }); } },
            });
        } finally {
            read.finish();
        }
    };

    const applyVisibility = () => {
        root.hidden = !enabled();
        if (root.hidden) reads.cancel();
        else void load();
    };
    const unsubscribe = pageSettings.subscribe((_next, changed) => {
        if (changed(['theme'])) applyTheme();
        if (changed(['showSunMoon'])) applyVisibility();
    });
    lifecycle = pageLifecycle.create({
        // A persisted page cannot finish a read while frozen. Abandon it and
        // read again on return; a resolved summit is kept.
        onSuspend: () => reads.cancel(),
        onResume: () => {
            // The opt-out may have changed while this page was frozen.
            awaitingRefresh = true;
            pageSettings.refresh(available => {
                awaitingRefresh = !available;
                if (!available) {
                    root.hidden = true;
                    return;
                }
                applyVisibility();
            });
            if (intoColumn()) placement.disconnect();
        },
        onDispose: () => {
            reads.cancel();
            placement.disconnect();
            unsubscribe();
            sunState.resetSubject();
            calculator.dispose();
            pageSettings.dispose();
        },
    });
    applyTheme();
    applyVisibility();
    return { element: root, lifecycle };
}

export const ascentSummitSun = Object.freeze({ mount: mountAscentSummitSun });
