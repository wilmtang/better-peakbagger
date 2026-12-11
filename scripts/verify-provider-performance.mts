// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hidden native-browser responsiveness gate for the provider-page GPX parser.
// It never navigates to Garmin or Strava and makes no network request.

import fs from 'node:fs/promises';
import { chromium, firefox, type Browser, type BrowserType, type LaunchOptions, type Page } from 'playwright';
import { MAX_GPX_TRACK_POINTS } from '../src/capture/capture-resource-limits.ts';
import { assertChromeLaunchAllowed } from './chrome-launch-guard.mts';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';

interface PerformanceCase {
    points: number;
    maxMs: number;
    extensions?: boolean;
}

interface MeasureOptions {
    overLimit?: boolean;
    extensions?: boolean;
}

interface MeasureResult {
    elapsedMs: number;
    parsedPoints: number;
    rejected: boolean;
    bytes?: number;
    expectedRejection?: boolean;
}

interface ProviderParserGlobals {
    BPBProviderPage: {
        parseGpxData(gpx: string): { segments: unknown[][] };
    };
}

interface BrowserTarget {
    name: string;
    engine: BrowserType;
    launch: LaunchOptions;
}

const providerBundle = await fs.readFile(new URL('../dist/provider-page.js', import.meta.url), 'utf8');
const VIEWPORT = { width: 1280, height: 720 };
const CASES: readonly PerformanceCase[] = Object.freeze([
    { points: 1000, maxMs: 200 },
    { points: 5000, maxMs: 300 },
    { points: 20000, maxMs: 500 },
    { points: MAX_GPX_TRACK_POINTS, maxMs: 1000 },
    // Whitespace and per-point extensions materialize extra DOM nodes. Allow
    // two seconds at the long-recording cap; this parser is still synchronous.
    { points: MAX_GPX_TRACK_POINTS, extensions: true, maxMs: 2000 },
]);
const LIMIT_REJECTION_MAX_MS = 300;

const measure = (
    page: Page,
    points: number,
    { overLimit = false, extensions: withExtensions = false }: MeasureOptions = {},
): Promise<MeasureResult> => page.evaluate(({ count, reject, extensions }) => {
    const trackPoints = Array.from({ length: count }, (_, index) =>
        `      <trkpt lat="${47 + index / 100000}" lon="${-122 + index / 100000}">\n`
        + `        <ele>${100 + index % 100}</ele>\n        <time>2026-09-03T12:00:00Z</time>\n`
        + (extensions ? '        <extensions>\n          <gpxtpx:TrackPointExtension>\n'
            + '            <gpxtpx:hr>120</gpxtpx:hr>\n          </gpxtpx:TrackPointExtension>\n        </extensions>\n' : '')
        + '      </trkpt>\n').join('');
    const gpx = '<gpx xmlns="http://www.topografix.com/GPX/1/1" '
        + `xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><trkseg>${trackPoints}</trkseg></trk></gpx>`;
    const bytes = new TextEncoder().encode(gpx).byteLength;
    const started = performance.now();
    try {
        const parsed = (globalThis as unknown as ProviderParserGlobals).BPBProviderPage.parseGpxData(gpx);
        return {
            elapsedMs: performance.now() - started,
            parsedPoints: parsed.segments[0]?.length || 0,
            rejected: false,
            bytes,
        };
    } catch (error) {
        return {
            elapsedMs: performance.now() - started,
            parsedPoints: 0,
            rejected: (error as { code?: unknown } | null | undefined)?.code === 'gpx-too-large',
            expectedRejection: reject,
        };
    }
}, { count: points, reject: overLimit, extensions: withExtensions });

const verifyBrowser = async ({ name, engine, launch }: BrowserTarget) => {
    let browser: Browser | null = null;
    try {
        if (engine === chromium) assertChromeLaunchAllowed();
        else assertFirefoxLaunchAllowed();
        browser = await engine.launch({ headless: true, ...launch });
        const page = await browser.newPage({ viewport: VIEWPORT });
        await page.route('**/*', route => route.abort());
        await page.setContent('<!doctype html><main></main>');
        await page.addScriptTag({ content: providerBundle });
        const measurements = [];
        for (const item of CASES) {
            const result = await measure(page, item.points, { extensions: !!item.extensions });
            if (result.rejected || result.parsedPoints !== item.points || result.elapsedMs > item.maxMs) {
                throw new Error(`${name} ${item.points}-point parse failed its ${item.maxMs} ms bound: ${JSON.stringify(result)}`);
            }
            measurements.push({
                points: item.points,
                extensions: !!item.extensions,
                bytes: result.bytes,
                parseMs: Math.round(result.elapsedMs * 10) / 10,
            });
        }
        const rejected = await measure(page, MAX_GPX_TRACK_POINTS + 1, { overLimit: true });
        if (!rejected.rejected || rejected.elapsedMs > LIMIT_REJECTION_MAX_MS) {
            throw new Error(`${name} limit rejection failed its ${LIMIT_REJECTION_MAX_MS} ms bound: ${JSON.stringify(rejected)}`);
        }
        console.log(JSON.stringify({
            browser: name,
            version: browser.version(),
            hidden: true,
            viewport: `${VIEWPORT.width}x${VIEWPORT.height}`,
            measurements,
            limitRejectionMs: Math.round(rejected.elapsedMs * 10) / 10,
        }));
    } finally {
        await browser?.close();
    }
};

await verifyBrowser({ name: 'Chrome for Testing', engine: chromium, launch: { channel: 'chromium' } });
await verifyBrowser({ name: 'Firefox', engine: firefox, launch: {} });
