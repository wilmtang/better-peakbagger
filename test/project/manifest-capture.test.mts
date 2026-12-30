// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
    COPY_FILES,
    ENTRIES,
    VENDOR_COPY
} from '../../scripts/build-config.mts';

interface ContentScript { js: string[]; css?: string[]; matches: string[]; world?: string; run_at?: string; all_frames?: boolean; [field: string]: unknown; }
interface ExtensionManifest {
    content_scripts: ContentScript[]; host_permissions: string[]; optional_host_permissions: string[];
    web_accessible_resources: { resources: string[]; matches: string[] }[]; permissions: string[];
    action: { default_popup?: string; [field: string]: unknown }; background: { service_worker: string; scripts: string[]; [field: string]: unknown };
    browser_specific_settings: { gecko: { id?: string; strict_min_version?: string; data_collection_permissions: { required: string[]; [field: string]: unknown }; [field: string]: unknown }; gecko_android: { strict_min_version?: string }; [field: string]: unknown }; [field: string]: unknown;
}
const manifest = JSON.parse(await fs.readFile(new URL('../../manifest.json', import.meta.url), 'utf8')) as ExtensionManifest;
const packageJson = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8'));

// The build config is the single source of truth for what each bundle contains.
// The manifest only names bundle files; these helpers cross-check the two so a
// bundle can't silently lose a module or reorder its dependencies.
const bundle = (out: string) => ENTRIES.find(entry => entry.out === out);
const bundleSources = (out: string) => bundle(out)?.sources;
const contentEntry = (js: string) => manifest.content_scripts.find(entry => entry.js.includes(js));

test('capture permissions are explicit and provider access remains activeTab-only', () => {
    assert.equal(manifest.version, packageJson.version);
    for (const permission of ['activeTab', 'scripting', 'tabGroups', 'storage', 'alarms']) {
        assert.ok(manifest.permissions.includes(permission));
    }
    assert.equal(manifest.permissions.includes('cookies'), false,
        'capture must use the site session without reading cookie values');
    assert.ok(manifest.host_permissions.every(pattern => pattern.includes('peakbagger.com')));
    assert.ok(manifest.host_permissions.every(pattern => !/garmin|strava/i.test(pattern)));
    const declarativeMatches = [
        ...manifest.content_scripts.flatMap(entry => entry.matches),
        ...manifest.web_accessible_resources.flatMap(entry => entry.matches),
    ];
    assert.ok(declarativeMatches.every(pattern => pattern.startsWith('https://')),
        'content scripts and exposed resources must stay inside the HTTPS permission boundary');
    // One host convention, and it is the one host_permissions already states.
    // The manifest used to mix two: most entries enumerated www and the apex
    // while the theme, BigMap, and web-accessible entries used
    // https://*.peakbagger.com/*, which reaches subdomains the extension holds
    // no host permission for -- a content script injected where its own fetches
    // would be refused.
    const permittedHosts = manifest.host_permissions.map(pattern => pattern.replace(/\/\*$/, ''));
    assert.deepEqual(permittedHosts.slice().sort(),
        ['https://peakbagger.com', 'https://www.peakbagger.com']);
    for (const pattern of declarativeMatches) {
        assert.ok(permittedHosts.some(host => pattern.startsWith(`${host}/`)),
            `${pattern} reaches outside host_permissions`);
    }
    assert.equal(manifest.action.default_popup, 'popup/popup.html');
});

test('the worker ships as one bundle for both Chrome and Firefox', () => {
    // Chrome runs background.service_worker; Firefox runs background.scripts.
    // Both now point at the single bundled worker, so the two-list drift that
    // used to be possible (a module added to one array only) cannot happen.
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.deepEqual(manifest.background.scripts, ['background.js']);
    // The fail-closed coordinator is composed from these modules, in order.
    assert.deepEqual(bundleSources('background.js'),
        ['ui/units.ts', 'gpx/map-route-limits.ts', 'gpx/gpx-metrics.ts', 'capture/upload-limits.ts', 'capture/capture-core.ts', 'capture/capture-phases.ts', 'capture/capture-error-policy.ts', 'capture/capture-diagnostics.ts', 'capture/provider-url.ts', 'capture/provider-timing.ts', 'terrain/terrain-tiles.ts', 'terrain/terrain-cache.ts', 'settings/settings-schema.ts', 'settings/settings.ts', 'settings/settings-transfer.ts', 'favorites/favorite-climbers.ts', 'github/github-errors.ts', 'github/github-api.ts', 'github/github-auth.ts', 'github/github-client.ts', 'github/github-write-queue.ts', 'photos/imgbb-client.ts', 'photos/imgbb-auth.ts', 'photos/photo-project.ts', 'photos/photo-library.ts', 'photos/photo-store.ts', 'photos/photo-backup.ts', 'photos/report-photo.ts', 'reports/report-markup.ts', 'peakbagger/peakbagger-origin.ts', 'peakbagger/peakbagger-cloudflare.ts', 'peakbagger/peakbagger-response.ts', 'peakbagger/peakbagger-error.ts', 'peakbagger/peakbagger-request.ts', 'caltopo/caltopo-import.ts', 'alltrails/alltrails-import.ts', 'gaia/gaia-import.ts', 'gpx/saved-gpx-source.ts', 'onx/onx-import.ts', 'background/public-errors.ts', 'background/peakbagger-request-scheduler.ts', 'background/favorites-store.ts', 'background/github-routes.ts', 'background/report-photo-service.ts', 'background/photo-routes.ts', 'background/settings-file-routes.ts', 'background/terrain-activation.ts', 'background/trusted-actions.ts', 'background/gpx-handoff-routes.ts', 'background/caltopo-routes.ts', 'background/alltrails-routes.ts', 'background/gaia-routes.ts', 'background/onx-routes.ts', 'background/terrain-prefetch.ts', 'garmin/fit-message-reader.ts', 'garmin/fit-activity.ts', 'garmin/garmin-api.ts', 'garmin/garmin-store.ts', 'garmin/garmin-imports.ts', 'background/options-tab-routes.ts', 'background/background.ts']);
    assert.deepEqual(bundleSources('provider-page.js'), [
        'capture/provider-url.ts',
        'capture/provider-response.ts',
        'capture/capture-error-policy.ts',
        'capture/provider-timing.ts',
        'gpx/gpx-parse.ts',
        'net/request-deadline.ts',
        'capture/provider-page.ts',
    ]);
    assert.deepEqual(bundleSources('peakbagger-page.js'), [
        'peakbagger/peakbagger-origin.ts',
        'peakbagger/peakbagger-cloudflare.ts',
        'peakbagger/peakbagger-response.ts',
        'peakbagger/peakbagger-error.ts',
        'peakbagger/peakbagger-request.ts',
        'peakbagger/peakbagger-page.ts',
    ]);
    assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions.required, ['locationInfo']);
    assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, '152.0');
    assert.equal(manifest.browser_specific_settings.gecko_android.strict_min_version, '142.0');
    assert.equal(manifest.minimum_chrome_version, '128');
});

test('climber cards stay in the isolated top-level Peakbagger surface', () => {
    const entry = contentEntry('content/climber-hover-card.js');
    assert.deepEqual(entry!.matches, ['https://www.peakbagger.com/*', 'https://peakbagger.com/*']);
    assert.equal(entry!.world || 'ISOLATED', 'ISOLATED');
    assert.equal(entry!.all_frames, false);
    assert.equal(entry!.run_at, 'document_end');
    assert.deepEqual(entry!.css, ['css/climber-hover-card.css']);
    assert.deepEqual(bundleSources('content/climber-hover-card.js'), ['favorites/climber-hover-card.ts']);
    assert.ok(COPY_FILES.some(([source, output]) => source === 'src/favorites/climber-hover-card.css'
        && output === 'css/climber-hover-card.css'));
});

test('snow catalog and overlay preferences share an isolated map bundle without new host permissions', () => {
    const entry = contentEntry('content/peak-snow.js');
    assert.equal(entry!.world || 'ISOLATED', 'ISOLATED'); assert.equal(entry!.all_frames, true);
    assert.equal(entry!.run_at, 'document_end');
    assert.ok(entry!.matches.some(pattern => /mastermap\.aspx/i.test(pattern)));
    assert.ok(entry!.matches.some(pattern => /ascent\.aspx/i.test(pattern)));
    assert.deepEqual(contentEntry('content/peak-cards.js')!.css, ['css/peak-snow.css', 'css/summit-cloud.css', 'css/experimental-mark.css']);
    assert.deepEqual(bundleSources('content/peak-snow.js'), ['snow/peak-snow.ts', 'maps/map-layer-bridge.ts']);
    assert.ok(COPY_FILES.some(([source, output]) => source === 'src/snow/peak-snow.css' && output === 'css/peak-snow.css'));
    assert.ok(![...manifest.host_permissions, ...manifest.optional_host_permissions].some(pattern => /usda/.test(pattern)));
});

test('peak-card layout stays isolated and shares the peak display schema', () => {
    const entry = contentEntry('content/peak-cards.js');
    assert.equal(entry!.world || 'ISOLATED', 'ISOLATED'); assert.equal(entry!.all_frames, false);
    assert.equal(entry!.run_at, 'document_end');
    assert.ok(entry!.matches.every(pattern => /\/peak\.aspx\*$/i.test(pattern)));
    assert.deepEqual(bundleSources('content/peak-cards.js'), ['maps/peak-cards.ts']);
    assert.ok(COPY_FILES.some(([source, output]) => source === 'src/ui/peak-card-layout.css' && output === 'css/peak-card-layout.css'));
});

test('summit cloud loads before its shared layout owner without new network permissions', () => {
    const entry = contentEntry('content/summit-cloud.js');
    assert.equal(entry!.world || 'ISOLATED', 'ISOLATED'); assert.equal(entry!.all_frames, false);
    assert.ok(entry!.matches.every(pattern => /\/peak\.aspx\*$/i.test(pattern)));
    assert.deepEqual(entry!.js, ['content/summit-cloud.js', 'content/peak-cards.js']);
    assert.deepEqual(bundleSources('content/summit-cloud.js'), ['weather/summit-cloud-entry.ts']);
    assert.ok(COPY_FILES.some(([source, output]) => source === 'src/weather/summit-cloud.css' && output === 'css/summit-cloud.css'));
    assert.ok(!manifest.host_permissions.some(pattern => /open-meteo/.test(pattern)));
});

for (const { name, origin, host, excludedOptional } of [
    { name: 'ImgBB upload access is optional and scoped to its API origin', origin: 'https://api.imgbb.com/*', host: 'imgbb.com' },
    { name: 'Gaia import access is optional and scoped to the Gaia web app', origin: 'https://www.gaiagps.com/*', host: 'gaiagps.com' },
    { name: 'CalTopo import access is optional and scoped to its map host', origin: 'https://caltopo.com/*', host: 'caltopo.com' },
    { name: 'AllTrails import access is optional and scoped to its web app', origin: 'https://www.alltrails.com/*', host: 'alltrails.com' },
    { name: 'Strava heatmap access is optional and scoped to its tile host', origin: 'https://content-a.strava.com/*', host: 'strava.com' },
    { name: 'onX import access is optional and excludes its identity service', origin: 'https://backcountry.onxmaps.com/*', host: 'onxmaps.com', excludedOptional: 'identity.onxmaps.com' },
]) {
    test(name, () => {
        assert.ok(manifest.optional_host_permissions.includes(origin));
        assert.ok(!manifest.host_permissions.some(pattern => pattern.includes(host)));
        if (excludedOptional) assert.ok(!manifest.optional_host_permissions.some(pattern => pattern.includes(excludedOptional)));
    });
}

test('the canonical unpacked extension opens Chrome settings in a full tab', () => {
    assert.deepEqual(manifest.options_ui, {
        page: 'options/options.html',
        open_in_tab: true
    });
});

test('extension panels share one pre-paint theme bootstrap', () => {
    assert.deepEqual(bundleSources('options/options-head.js'),
        ['settings/settings-schema.ts', 'settings/settings.ts', 'theme/panel-theme.ts']);
    assert.deepEqual(bundleSources('popup/popup-head.js'),
        ['settings/settings-schema.ts', 'settings/settings.ts', 'theme/panel-theme.ts']);
    assert.deepEqual(bundleSources('popup/popup.js'), ['capture/provider-url.ts', 'capture/capture-phases.ts', 'capture/capture-error-policy.ts', 'capture/match-confidence.ts', 'peakbagger/peakbagger-origin.ts', 'settings/settings-schema.ts', 'settings/settings.ts', 'ui/units.ts', 'ui/stable-text.ts', 'popup-main.js']);
});

test('the site theme runs its tiny fallback before the full dynamic bundle', () => {
    const themeEntry = contentEntry('content/theme.js');
    assert.ok(themeEntry);
    assert.equal(themeEntry.run_at, 'document_start');
    assert.deepEqual(themeEntry.js, ['content/theme-early.js', 'content/theme.js']);
    assert.deepEqual(bundleSources('content/theme-early.js'),
        ['theme/theme-resolve.ts', 'theme/theme-bootstrap.ts', 'theme/theme-early.ts']);
    assert.deepEqual(bundleSources('content/theme.js'), [
        'settings/settings-schema.ts',
        'settings/settings.ts',
        'theme/theme-bootstrap.ts',
        'theme/dynamic-inline-colors.ts',
        'theme/site-dark-css.ts',
        'theme/theme.ts',
    ]);
});

test('the Buddy refresh helper confines first-party navigation to Peakbagger origins', async () => {
    assert.ok(COPY_FILES.some(([source, target]) =>
        source === 'options/buddy-refresh.html' && target === 'options/buddy-refresh.html'));
    const html = await fs.readFile(new URL('../../options/buddy-refresh.html', import.meta.url), 'utf8');
    assert.match(html, /<script src="buddy-refresh\.js" defer><\/script>/);
    assert.ok(bundle('options/buddy-refresh.js'));
    const source = await fs.readFile(new URL('../../dist/options/buddy-refresh.js', import.meta.url), 'utf8');
    for (const [hash, origin] of [
        ['', 'https://www.peakbagger.com'],
        ['#origin=https%3A%2F%2Fpeakbagger.com', 'https://peakbagger.com'],
        ['#origin=https%3A%2F%2Fwww.peakbagger.com%3A8443', 'https://www.peakbagger.com:8443'],
        ['#origin=https%3A%2F%2Fevil.test', 'https://www.peakbagger.com'],
        ['#origin=http%3A%2F%2Fpeakbagger.com', 'https://www.peakbagger.com'],
        ['#origin=https%3A%2F%2Fpeakbagger.com%2Fevil', 'https://www.peakbagger.com'],
    ]) {
        let destination;
        vm.runInNewContext(source, { URL, URLSearchParams, location: { hash, replace: (url: string) => { destination = url; } } });
        assert.equal(destination, `${origin}/report/report.aspx?r=b`);
    }
});

// Parse the module graph instead of depending on upstream minifier formatting.
// MapLibre 6.12 imports a shared sibling; 6.13 bundles that code into each entry.
const moduleImports = async (source: string) => {
    const { metafile } = await build({
        stdin: { contents: source, sourcefile: 'module.mjs' },
        bundle: true, write: false, format: 'esm', external: ['*'],
        metafile: true, logLevel: 'silent',
    });
    return metafile.inputs['module.mjs'].imports.map(entry => entry.path);
};

test('Instagram display access remains optional and its helper is packaged without static site injection', () => {
    assert.ok(manifest.optional_host_permissions.includes('https://www.instagram.com/*'));
    assert.ok(!manifest.host_permissions.some(pattern => pattern.includes('instagram.com')));
    assert.ok(!manifest.content_scripts.some(entry => entry.matches.some(pattern => pattern.includes('instagram.com'))));
    assert.deepEqual(bundleSources('content/instagram-provider.js'), ['reports/instagram-provider.ts']);
});

test('packaged module imports include inline imports, re-exports and literal dynamic imports', async () => {
    assert.deepEqual(await moduleImports('const x = 1; import { y } from "./shared.mjs";'
        + 'export { z } from "https://example.test/remote.mjs";'
        + 'import(`./worker.mjs`); console.log(x, y);'),
    ['./shared.mjs', 'https://example.test/remote.mjs', './worker.mjs']);
    assert.deepEqual(await moduleImports('export const selfContained = true;'), []);
});

test('3D terrain is isolated from Peakbagger globals in an extension-owned frame', async () => {
    const analyzerEntry = contentEntry('content/gpx-analyzer.js');
    assert.ok(analyzerEntry);
    assert.equal(analyzerEntry.world, 'MAIN');
    assert.deepEqual(analyzerEntry.js, ['vendor/chart.umd.min.js', 'vendor/time-zones.js', 'content/gpx-analyzer.js']);
    assert.deepEqual(analyzerEntry.css, ['css/sun-calculator.css']);
    assert.deepEqual(bundleSources('content/gpx-analyzer.js'),
        ['ui/units.ts', 'ui/dom.ts', 'ui/page-lifecycle.ts', 'gpx/gpx-parse.ts', 'gpx/gpx-time-cursor.ts', 'gpx/gpx-local-clock.ts', 'gpx/map-route-limits.ts', 'gpx/gpx-metrics.ts', 'gpx/gpx-segment-diagnostics.ts', 'gpx/map-frame-lifecycle.ts', 'gpx/map-viewport.ts', 'gpx/map-overlay.ts', 'gpx/gpx-panel-css.ts', 'terrain/terrain-basemap.ts', 'terrain/terrain-camera.ts', 'terrain/terrain-compass.ts', 'terrain/terrain-coordinator.ts', 'terrain/terrain-failure.ts', 'maps/peak-markers.ts', 'peakbagger/peakbagger-origin.ts', 'peakbagger/peakbagger-cloudflare.ts', 'peakbagger/peakbagger-response.ts', 'peakbagger/peakbagger-error.ts', 'peakbagger/peakbagger-request.ts', 'settings/settings-schema.ts', 'settings/page-settings-client.ts', 'theme/theme-resolve.ts', 'ascent/ascent-page.ts', 'time/mountain-time.ts', 'sun/sun-position.ts', 'sun/sun-state.ts', 'sun/sun-calculator.ts', 'peakbagger/peak-page-fields.ts', 'ascent/ascent-weather-subject.ts', 'sun/ascent-summit-sun.ts', 'gpx/gpx-analyzer.ts']);

    const terrainEntry = manifest.content_scripts.find(entry =>
        entry.js.includes('content/terrain-map.js') && entry.matches.some(pattern => /ascent\.aspx/i.test(pattern)));
    assert.ok(terrainEntry);
    assert.equal(terrainEntry.world, undefined, 'terrain should run in the default isolated extension world');
    assert.deepEqual(terrainEntry.js, ['content/terrain-map.js']);
    assert.deepEqual(terrainEntry.css, ['css/terrain-map.css']);
    // terrain-failure.js is in this bundle because the bridge validates the
    // failure reason it relays against that module's set rather than a local
    // copy of it; a copy is how a reason the bridge had not heard of reached
    // the user as the wrong message. terrain-lifecycle.js likewise keeps the
    // parked-frame TTL shared with reviewer metadata instead of duplicating it.
    assert.deepEqual(bundleSources('content/terrain-map.js'), ['terrain/terrain-camera.ts', 'terrain/terrain-failure.ts', 'terrain/terrain-lifecycle.ts', 'settings/settings-schema.ts', 'settings/settings.ts', 'terrain/terrain-map.ts']);
    assert.ok(terrainEntry.matches.every(pattern => /peakbagger\.com\/climber\/(?:a|A)scent\.aspx/.test(pattern)));

    // Both entries are pages a Peakbagger tab has to be able to reach: the
    // terrain frame is embedded, and the photo guide is opened from the trip
    // report editor's image popover.
    assert.deepEqual(manifest.web_accessible_resources, [{
        resources: ['terrain/terrain.html', 'terrain/vector.html', 'images/maptoolkit-attribution.png', 'reports/instagram.html', 'photos/guide.html', 'custom-overlay/editor.html'],
        matches: ['https://www.peakbagger.com/*', 'https://peakbagger.com/*']
    }]);
    // The extension-owned frame imports the local MapLibre ESM distribution
    // with its guarded terrain LOD patch. There is no page global or script-order
    // dependency for renderer startup.
    const terrainFrame = await fs.readFile(new URL('../../terrain/terrain.html', import.meta.url), 'utf8');
    assert.match(terrainFrame, /<script\s+type=["']module["']\s+src=["']terrain-frame\.js["']/);
    assert.doesNotMatch(terrainFrame, /vendor\/maplibre-gl\.js|\bmaplibregl\b/);
    for (const artifact of [
        ['maplibre-gl/dist/maplibre-gl.mjs', 'vendor/maplibre-gl.mjs'],
        ['maplibre-gl/dist/maplibre-gl-worker.mjs', 'vendor/maplibre-gl-worker.mjs'],
        ['maplibre-gl/dist/maplibre-gl-shared.mjs', 'vendor/maplibre-gl-shared.mjs'],
        ['maplibre-gl/dist/maplibre-gl.css', 'vendor/maplibre-gl.css'],
        ['maplibre-gl/LICENSE.txt', 'vendor/maplibre-LICENSE.txt']
    ]) {
        assert.ok(VENDOR_COPY.some(entry => entry[0] === artifact[0] && entry[1] === artifact[1]),
            `${artifact[1]} must be packaged from MapLibre's local npm distribution`);
    }
    const [frameSource, rendererSource, workerSource] = await Promise.all([
        fs.readFile(new URL('../../dist/terrain/terrain-frame.js', import.meta.url), 'utf8'),
        fs.readFile(new URL('../../dist/vendor/maplibre-gl.mjs', import.meta.url), 'utf8'),
        fs.readFile(new URL('../../dist/vendor/maplibre-gl-worker.mjs', import.meta.url), 'utf8'),
        fs.access(new URL('../../dist/vendor/maplibre-gl-shared.mjs', import.meta.url)),
    ]);
    assert.deepEqual(await moduleImports(frameSource), ['../vendor/maplibre-gl.mjs'],
        'the terrain entry must resolve MapLibre only from its packaged ESM file');
    for (const [name, source] of [['renderer', rendererSource], ['worker', workerSource]]) {
        const imports = await moduleImports(source);
        assert.ok(imports.every(specifier => specifier === './maplibre-gl-shared.mjs'),
            `the copied ${name} may import only its packaged shared sibling: ${JSON.stringify(imports)}`);
    }
    assert.doesNotMatch(terrainFrame, /<script[^>]+src=["']https?:/i,
        'the terrain frame must load renderer code only from the extension origin');
    const terrainBundle = ENTRIES.find(entry => entry.out === 'terrain/terrain-frame.js');
    assert.equal(terrainBundle!.format, 'esm');
    assert.deepEqual(terrainBundle!.browserImports, { 'maplibre-gl': '../vendor/maplibre-gl.mjs' });
    assert.deepEqual(bundleSources('terrain/terrain-frame.js'), ['gpx/map-route-limits.ts', 'peakbagger/peakbagger-origin.ts', 'terrain/terrain-camera.ts', 'settings/settings-schema.ts', 'settings/settings.ts', 'terrain/terrain-cache.ts', 'terrain/terrain-tiles.ts', 'terrain/terrain-frame-runtime.ts', 'terrain/terrain-frame.ts']);
    const frameEntrySource = await fs.readFile(new URL('../../src/terrain/terrain-frame.ts', import.meta.url), 'utf8');
    assert.match(frameEntrySource, /import \* as maplibre from ['"]maplibre-gl['"]/);
    assert.match(frameEntrySource, /settings\.requireCurrent\(\)/,
        'the web-accessible frame must re-check the feature gate itself');
    assert.doesNotMatch(frameEntrySource, /globalThis\.maplibregl/);
    assert.ok(manifest.host_permissions.every(pattern => !pattern.includes('mapterhorn.com')),
        'public CORS tiles must not broaden persistent extension host access');
});

test('every script that reads the time zone borders finds them loaded', async () => {
    // Whether an entry runs on the plainest page another entry's pattern names.
    const runsOn = ({ matches }: ContentScript, pattern: string) => matches.some(match =>
        new RegExp(`^${match.split('*').map(part => part.replace(/[.?/]/g, '\\$&')).join('.*')}$`).test(pattern.replaceAll('*', '')));
    const readers = (await Promise.all(ENTRIES.map(async ({ out }) =>
        (await fs.readFile(new URL(`../../dist/${out}`, import.meta.url), 'utf8')).includes('BPBTimeZones') ? out : null))).filter(out => out !== null);
    assert.ok(readers.includes('content/gpx-analyzer.js') && readers.includes('content/ascent-editor.js'));
    for (const out of readers) {
        if (!out.startsWith('content/')) continue;
        const entry = contentEntry(out);
        assert.ok(entry, `${out} is a manifest script`);
        // Separate entries run in no fixed order, so a bundle's own entry lists
        // the borders first or they load at an earlier run_at.
        const own = entry.js.indexOf('vendor/time-zones.js');
        const before = manifest.content_scripts.some(other => other.run_at === 'document_start' && other.world === entry.world
            && other.js.includes('vendor/time-zones.js') && (other.all_frames || !entry.all_frames)
            && entry.matches.every(match => runsOn(other, match)));
        assert.ok(own >= 0 ? own < entry.js.indexOf(out) : entry.run_at === 'document_end' && before, `${out} loads after the borders`);
    }
    // Chrome injects a file once per page and run_at, even when a second entry
    // wants it in the other world. That entry would silently go without.
    for (const [index, first] of manifest.content_scripts.entries()) {
        for (const second of manifest.content_scripts.slice(index + 1)) {
            if (first.world === second.world || first.run_at !== second.run_at
                || !(first.matches.some(match => runsOn(second, match)) || second.matches.some(match => runsOn(first, match)))) continue;
            assert.deepEqual(first.js.filter(script => second.js.includes(script)), [], 'two worlds share a script in one pass');
        }
    }
    const pages = readers.filter(out => !out.startsWith('content/'));
    assert.deepEqual(pages.sort(), ['map/peak-map.js', 'terrain/terrain-frame.js']);
    const [terrain, gate] = await Promise.all(['terrain/terrain.html', 'src/maps/standalone/peak-map-gate.ts']
        .map(file => fs.readFile(new URL(`../../${file}`, import.meta.url), 'utf8')));
    assert.match(terrain, /<script defer src="\.\.\/vendor\/time-zones\.js">[\s\S]*terrain-frame\.js/);
    assert.match(gate, /vendor\/time-zones\.js[\s\S]*peak-map\.js/);
});

test('Full Screen GPS maps get a narrow read-only bridge and a MAIN-world Leaflet enhancer', () => {
    const bridgeEntry = contentEntry('content/big-map-bridge.js');
    const pageEntry = contentEntry('content/big-map.js');
    assert.ok(bridgeEntry);
    assert.deepEqual(bridgeEntry.js, ['content/big-map-bridge.js']);
    assert.deepEqual(bundleSources('content/big-map-bridge.js'), ['settings/settings-schema.ts', 'settings/settings.ts', 'maps/map-settings-bridge.ts', 'maps/big-map-bridge.ts']);
    assert.equal(bridgeEntry.world, undefined);
    assert.ok(pageEntry);
    // The MAIN-world enhancer also bundles the shared metrics + basemap +
    // peak-feed and failure-semantics modules the 3D coordinator depends on,
    // before big-map.js.
    assert.deepEqual(pageEntry.js, ['content/big-map.js']);
    assert.equal(pageEntry.world, 'MAIN');
    assert.deepEqual(bundleSources('content/big-map.js'),
        ['ui/page-lifecycle.ts', 'gpx/map-route-limits.ts', 'gpx/gpx-metrics.ts', 'gpx/map-frame-lifecycle.ts', 'terrain/terrain-basemap.ts', 'terrain/terrain-camera.ts', 'terrain/terrain-compass.ts', 'terrain/terrain-coordinator.ts', 'terrain/terrain-failure.ts', 'maps/peak-markers.ts', 'settings/settings-schema.ts', 'theme/theme-resolve.ts', 'maps/big-map.ts']);
    assert.ok(pageEntry.matches.every(pattern => /bigmap/i.test(pattern)));

    // The shared 3D terrain bridge is injected on BigMap too (isolated world,
    // with the terrain stylesheet) so the Full Screen map can flip to 3D.
    const bigMapTerrain = manifest.content_scripts.find(entry =>
        entry.js.includes('content/terrain-map.js') && entry.matches.every(pattern => /bigmap/i.test(pattern)));
    assert.ok(bigMapTerrain, 'BigMap should inject the terrain bridge');
    assert.deepEqual(bigMapTerrain.js, ['content/terrain-map.js']);
    assert.deepEqual(bigMapTerrain.css, ['css/terrain-map.css']);
    assert.equal(bigMapTerrain.world, undefined);

    // Preserve production order: the MAIN coordinator runs before the isolated
    // terrain bundle on the same page.
    assert.ok(manifest.content_scripts.indexOf(pageEntry) < manifest.content_scripts.indexOf(bigMapTerrain),
        'the BigMap MAIN bundle must run before the isolated terrain bundle');
});

test('BigMap overlay owners load for both native Map path spellings and route groups', () => {
    const matches = (pattern: string, url: string) => new RegExp('^' + pattern.split('*')
        .map((part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(url);
    for (const host of ['www.peakbagger.com', 'peakbagger.com']) {
        for (const pathname of ['/Map/BigMap.aspx', '/map/BigMap.aspx', '/map/bigmap.aspx']) {
            for (const group of ['rc', 'rt']) {
                const url = `https://${host}${pathname}?t=G&d=2096&c=40786&gt=${group}`;
                for (const script of ['content/map-layers.js', 'content/peak-snow.js']) {
                    assert.ok(contentEntry(script)!.matches.some(pattern => matches(pattern, url)), `${script} must load on ${url}`);
                }
            }
        }
    }
});

test('ascent editor integration is isolated to Peakbagger and capture never automates Save', async () => {
    const draftEntry = contentEntry('content/ascent-editor.js');
    assert.ok(draftEntry);
    assert.ok(draftEntry.matches.every(pattern => pattern.includes('peakbagger.com/climber/')));
    // The Markdown parser remains a separately loaded vendor script.
    assert.deepEqual(draftEntry.js, ['vendor/marked.umd.js', 'content/ascent-editor.js']);
    assert.deepEqual(draftEntry.css, ['css/report-editor.css', 'css/ascent-upload.css']);
    assert.deepEqual(bundleSources('content/ascent-editor.js'),
        ['ui/units.ts', 'ui/page-lifecycle.ts', 'capture/match-confidence.ts', 'capture/upload-limits.ts', 'peakbagger/peakbagger-origin.ts', 'ascent/ascent-draft.ts', 'gpx/gpx-parse.ts', 'gpx/map-route-limits.ts', 'gpx/gpx-metrics.ts', 'settings/settings-schema.ts', 'settings/settings.ts', 'gpx/gpx-attachment.ts', 'ascent/ascent-upload.ts', 'ascent/ascent-saved.ts', 'ascent/ascent-delete.ts', 'reports/report-markup.ts', 'reports/report-drafts.ts', 'ui/dom.ts', 'ui/runtime-message.ts', 'photos/report-photo.ts', 'photos/photo-project.ts', 'reports/report-local-photos.ts', 'reports/report-editor.ts']);
    const runtimeSource = await Promise.all([
        'src/ascent/ascent-draft.ts',
        'src/background/background.ts',
        'src/background/options-tab-routes.ts',
        'popup/popup.ts'
    ].map(path => fs.readFile(new URL(`../../${path}`, import.meta.url), 'utf8')));
    // The draft surface may disable native Save controls while queued. Its
    // only programmatic click must still be the acknowledged GPS Preview;
    // worker and popup code have no reason to address Save controls at all.
    const [draftSource, ...coordinators] = runtimeSource;
    assert.doesNotMatch(coordinators.join('\n'), /SaveButton|SaveButton2/);
    assert.deepEqual(draftSource.split('\n').map(line => line.trim()).filter(line => /\.click\s*\(/.test(line)),
        ['preview.click();']);
    assert.doesNotMatch(draftSource, /\.(?:submit|requestSubmit)\s*\(|__doPostBack/);
});

test('peak planning links are isolated to Peak.aspx in the extension world', () => {
    const peakLinks = contentEntry('content/peak-links.js');
    assert.ok(peakLinks);
    assert.deepEqual(peakLinks.css, ['css/peak-links.css']);
    assert.equal(peakLinks.run_at, 'document_end');
    assert.equal(peakLinks.world, undefined);
    assert.ok(peakLinks.matches.every(pattern => /peakbagger\.com\/(?:P|p)eak\.aspx/.test(pattern)));
});

test('the ascent sorter also reaches the Buddy List and Peak List endpoints', () => {
    const sorter = contentEntry('content/ascent-filter.js');
    assert.ok(sorter);
    assert.ok(sorter.css?.includes('css/column-resize.css'), 'load the shared move menu styles');
    assert.equal(sorter.run_at, 'document_start');
    assert.equal(sorter.world, undefined);
    assert.deepEqual(bundleSources('content/ascent-filter.js'),
        ['settings/settings-schema.ts', 'settings/settings.ts', 'favorites/favorite-climbers.ts', 'peakbagger/peakbagger-origin.ts', 'peakbagger/peakbagger-cloudflare.ts', 'peakbagger/peakbagger-response.ts', 'peakbagger/peakbagger-error.ts', 'peakbagger/peakbagger-request.ts', 'profile/profile-backup-core.ts', 'ui/trusted-action.ts', 'ascent/ascent-filter.ts']);
    for (const host of ['https://www.peakbagger.com', 'https://peakbagger.com']) {
        assert.ok(sorter.matches.includes(`${host}/report/report.aspx*`));
        assert.ok(sorter.matches.includes(`${host}/List.aspx*`));
        assert.ok(sorter.matches.includes(`${host}/list.aspx*`));
    }
});

test('the link to your own list view starts early on list pages only', () => {
    const script = contentEntry('content/list-my-ascents.js');
    assert.ok(script);
    assert.deepEqual(script.css, ['css/list-my-ascents.css']);
    assert.equal(script.run_at, 'document_start', 'the link is placed before the list paints');
    assert.equal(script.world, undefined);
    assert.deepEqual(bundleSources('content/list-my-ascents.js'), ['lists/list-my-ascents.ts']);
    assert.deepEqual([...script.matches].sort(), ['https://peakbagger.com', 'https://www.peakbagger.com']
        .flatMap(host => [`${host}/List.aspx*`, `${host}/list.aspx*`]).sort());
});

test('climber pages get the favorite toggle and confirmed Buddy refresh in the extension world', () => {
    const script = contentEntry('content/climber-favorite.js');
    assert.ok(script);
    assert.equal(script.run_at, 'document_end');
    assert.equal(script.world, undefined);
    assert.deepEqual(bundleSources('content/climber-favorite.js'),
        ['settings/settings-schema.ts', 'settings/settings.ts', 'favorites/favorite-climbers.ts', 'peakbagger/peakbagger-origin.ts', 'peakbagger/peakbagger-cloudflare.ts', 'peakbagger/peakbagger-response.ts', 'peakbagger/peakbagger-error.ts', 'peakbagger/peakbagger-request.ts', 'profile/profile-backup-core.ts', 'favorites/climber-favorite.ts', 'favorites/climber-ignore.ts']);
    assert.equal(script.matches.length, 4);
    assert.ok(script.matches.every(pattern => /peakbagger\.com\/climber\/(?:C|c)limber\.aspx/.test(pattern)));
});

test('peak report filtering starts early in the isolated world on both hosts', () => {
    const script = contentEntry('content/peak-report-filter.js');
    assert.equal(script!.run_at, 'document_start');
    assert.equal(script!.world, undefined);
    assert.equal(script!.matches.length, 4);
    assert.deepEqual(bundleSources('content/peak-report-filter.js'), ['favorites/peak-report-filter.ts']);
});

test('Peak-page 3D uses a narrow settings bridge, MAIN coordinator, and isolated renderer bridge', () => {
    const settingsBridge = contentEntry('content/peak-map-bridge.js');
    const pageCoordinator = contentEntry('content/peak-map.js');
    const terrainBridge = manifest.content_scripts.find(entry =>
        entry.js.includes('content/terrain-map.js')
        && entry.matches.every(pattern => /peakbagger\.com\/(?:P|p)eak\.aspx/.test(pattern)));

    assert.ok(settingsBridge);
    assert.deepEqual(settingsBridge.js, ['content/peak-map-bridge.js']);
    assert.deepEqual(bundleSources('content/peak-map-bridge.js'), ['settings/settings-schema.ts', 'settings/settings.ts', 'maps/map-settings-bridge.ts', 'maps/peak-map-bridge.ts']);
    assert.equal(settingsBridge.run_at, 'document_start');
    assert.equal(settingsBridge.world, undefined);

    assert.ok(pageCoordinator);
    assert.deepEqual(pageCoordinator.js, ['vendor/time-zones.js', 'content/peak-map.js']);
    assert.deepEqual(pageCoordinator.css, ['css/sun-calculator.css']);
    assert.deepEqual(bundleSources('content/peak-map.js'),
        ['ui/page-lifecycle.ts', 'peakbagger/peakbagger-origin.ts', 'terrain/terrain-basemap.ts', 'terrain/terrain-camera.ts', 'terrain/terrain-compass.ts', 'terrain/terrain-coordinator.ts', 'terrain/terrain-failure.ts', 'maps/peak-markers.ts', 'settings/settings-schema.ts', 'theme/theme-resolve.ts', 'time/mountain-time.ts', 'sun/sun-position.ts', 'sun/sun-state.ts', 'sun/sun-calculator.ts', 'maps/peak-map.ts']);
    assert.equal(pageCoordinator.run_at, 'document_end');
    assert.equal(pageCoordinator.world, 'MAIN');

    assert.ok(terrainBridge);
    assert.deepEqual(terrainBridge.css, ['css/terrain-map.css']);
    assert.deepEqual(terrainBridge.js, ['content/terrain-map.js']);
    assert.equal(terrainBridge.world, undefined);
    assert.ok(manifest.content_scripts.indexOf(pageCoordinator) < manifest.content_scripts.indexOf(terrainBridge),
        'the Peak MAIN coordinator must run before the isolated terrain bundle');
});

// Every bundle the manifest and the HTML pages reference must be a real build
// output. This is the replacement for hand-pinning src/ script arrays: if the
// manifest names a bundle the build config never produces, the load is dead.
test('every manifest and page bundle reference is a declared build output', () => {
    const outputs = new Set(ENTRIES.map(entry => entry.out));
    const referenced = new Set<string>();
    for (const entry of manifest.content_scripts) {
        for (const js of entry.js) if (!js.startsWith('vendor/')) referenced.add(js);
    }
    referenced.add(manifest.background.service_worker);
    for (const js of referenced) {
        assert.ok(outputs.has(js), `manifest references ${js}, which the build config never emits`);
    }
});

test('full-profile backup is isolated to ClimbListC with its own bundled surface', () => {
    const script = manifest.content_scripts.find(entry => entry.js?.includes('content/profile-backup.js'));
    assert.ok(script);
    assert.deepEqual(script.js, ['content/profile-backup.js']);
    assert.deepEqual(script.css, ['css/profile-backup.css']);
    assert.ok(script.matches.every(match => /climblistc\.aspx/i.test(match)));
    const entry = ENTRIES.find(candidate => candidate.out === 'content/profile-backup.js');
    assert.deepEqual(entry!.sources, ['peakbagger/peakbagger-origin.ts', 'peakbagger/peakbagger-cloudflare.ts', 'peakbagger/peakbagger-response.ts', 'peakbagger/peakbagger-error.ts', 'peakbagger/peakbagger-request.ts', 'profile/profile-backup-core.ts', 'ascent/ascent-snapshot.ts', 'reports/report-markup.ts', 'ascent/ascent-backup-source.ts', 'ui/dom.ts', 'ui/runtime-message.ts', 'ui/trusted-action.ts', 'profile/profile-backup.ts']);
});

test('individual and profile backups bundle the same Peakbagger source reader', () => {
    const individual = contentEntry('content/ascent-backup.js');
    assert.ok(individual);
    assert.deepEqual(individual.css, ['css/ascent-backup.css']);
    assert.deepEqual(bundleSources('content/ascent-backup.js'),
        ['peakbagger/peakbagger-origin.ts', 'peakbagger/peakbagger-cloudflare.ts', 'peakbagger/peakbagger-response.ts', 'peakbagger/peakbagger-error.ts', 'peakbagger/peakbagger-request.ts', 'profile/profile-backup-core.ts', 'reports/report-markup.ts', 'ascent/ascent-snapshot.ts', 'ascent/ascent-backup-source.ts', 'ascent/ascent-page.ts', 'ui/dom.ts', 'ui/runtime-message.ts', 'ui/trusted-action.ts', 'ascent/ascent-backup.ts']);
    assert.ok(bundleSources('content/profile-backup.js')!.includes('ascent/ascent-backup-source.ts'));
});

test('saved map handoffs share one independent isolated-world surface', () => {
    const entry = contentEntry('content/ascent-gaia.js');
    assert.ok(entry);
    assert.equal(entry.world, undefined);
    assert.equal(entry.run_at, 'document_end');
    assert.deepEqual(entry.css, ['css/ascent-gaia.css']);
    assert.ok(entry.matches.every(match => /\/climber\/ascent\.aspx/i.test(match)));
    assert.deepEqual(bundleSources('content/ascent-gaia.js'), [
        'settings/settings-schema.ts',
        'settings/settings.ts',
        'peakbagger/peakbagger-origin.ts',
        'peakbagger/peakbagger-cloudflare.ts',
        'peakbagger/peakbagger-response.ts',
        'peakbagger/peakbagger-error.ts',
        'peakbagger/peakbagger-request.ts',
        'ascent/ascent-page.ts',
        'caltopo/caltopo-import.ts',
        'alltrails/alltrails-import.ts',
        'gaia/gaia-import.ts',
        'gpx/saved-gpx-source.ts',
        'onx/onx-import.ts',
        'ui/dom.ts',
        'ui/page-lifecycle.ts',
        'ui/runtime-message.ts',
        'ui/trusted-action.ts',
        'ui/stable-text.ts',
        'ascent/ascent-gaia.ts',
    ]);
});

test('saved ascent table resizing has an independent isolated-world surface', () => {
    const layout = contentEntry('content/ascent-layout.js');
    assert.ok(layout);
    assert.equal(layout.world, undefined);
    assert.equal(layout.run_at, 'document_end');
    assert.deepEqual(layout.js, ['content/ascent-layout.js']);
    assert.deepEqual(layout.css, ['css/column-resize.css', 'css/ascent-layout.css']);
    assert.ok(layout.matches.every(match => /\/climber\/ascent\.aspx/i.test(match)));
    assert.deepEqual(bundleSources('content/ascent-layout.js'), [
        'ui/dom.ts',
        'ascent/ascent-table-split.ts',
        'ascent/ascent-layout.ts',
    ]);
});

test('ascent weather has an independent isolated bundle without API permissions', () => {
    const weather = contentEntry('content/ascent-weather.js');
    assert.ok(weather);
    assert.equal(weather.world, undefined);
    assert.equal(weather.run_at, 'document_end');
    assert.deepEqual(weather.js, ['content/ascent-weather.js']);
    assert.deepEqual(weather.css, ['css/card.css', 'css/card-drag.css', 'css/ascent-weather.css', 'css/weather-hourly-table.css']);
    assert.ok(COPY_FILES.some(([source, output]) => source === 'src/ui/card.css' && output === 'css/card.css'));
    assert.ok(weather.matches.every(match => /\/climber\/ascent\.aspx/i.test(match)));
    assert.deepEqual(bundleSources('content/ascent-weather.js'), ['ascent/ascent-weather.ts']);
    assert.ok(!JSON.stringify(manifest.host_permissions).includes('open-meteo'));
});

test('peak weather ships only on peak pages in the isolated world with its scoped CSS', () => {
    const weather = contentEntry('content/peak-weather.js');
    assert.ok(weather);
    assert.equal(weather.world, undefined);
    assert.equal(weather.run_at, 'document_end');
    assert.equal(weather.all_frames, false);
    assert.deepEqual(weather.js, ['content/peak-weather.js']);
    assert.deepEqual(weather.css, ['css/card.css', 'css/column-resize.css', 'css/peak-card-layout.css', 'css/peak-weather.css', 'css/weather-hourly-table.css']);
    assert.ok(weather.matches.every(match => /\/peak\.aspx/i.test(match)));
    assert.deepEqual(bundleSources('content/peak-weather.js'), ['weather/peak-weather-entry.ts']);
    assert.ok(!JSON.stringify(manifest.host_permissions).includes('open-meteo'));
});

// The MV3 service worker resolves its dependencies through the bundle, not
// importScripts. Boot the bundled worker and require that it comes up with its
// coordinator wired and its message listener registered.
test('private layers use optional runtime provider access and keep their approval page outside web-accessible resources', () => {
    assert(manifest.optional_host_permissions.includes('https://*/*'));
    assert(!manifest.host_permissions.includes('https://*/*'));
    assert(!manifest.web_accessible_resources.some(rule => rule.resources.includes('custom-overlay/access.html')));
    assert.deepEqual(bundleSources('custom-overlay/access.js'), ['maps/custom-layer-access.ts']);
});

test('the bundled service worker boots and registers its listener', async () => {
    const workerBundle = new URL('../../dist/background.js', import.meta.url);
    let bundleSource;
    try {
        bundleSource = readFileSync(workerBundle, 'utf8');
    } catch {
        assert.fail('dist/background.js is missing — run `npm run build` before the tests');
    }
    const context = vm.createContext({
        console, Math, Date, URL, URLSearchParams, structuredClone, btoa,
        fetch: async () => ({ ok: true, text: async () => '' })
    });
    context.globalThis = context;
    context.self = context;
    let registeredListener = false;
    context.chrome = {
        storage: {
            sync: { get: async () => ({}) },
            session: { get: async () => ({}) },
            local: { get: async () => ({}), set: async () => {} },
            onChanged: { addListener: () => {} },
        },
        runtime: {
            getURL: (resource: string) => `chrome-extension://test-extension/${resource}`,
            onMessage: { addListener: () => { registeredListener = true; } },
        },
        tabs: { onRemoved: { addListener: () => {} } },
        action: {},
        alarms: { create: () => {}, onAlarm: { addListener: () => {} } }
    };
    vm.runInContext(bundleSource, context, { filename: 'dist/background.js' });

    // The bundle publishes no globals (zero-globals ESM); the worker is alive iff
    // it registered its capture message listener.
    assert.ok(registeredListener,
        'the worker never registered its message listener, so capture is dead');
});

test('profile biography loads the shared editor and Markdown vendor without ascent entrypoints', () => {
    const entry = contentEntry('content/profile-editor.js');
    assert.deepEqual(entry!.js, ['vendor/marked.umd.js', 'content/profile-editor.js']);
    assert.deepEqual(entry!.css, ['css/report-editor.css']);
    assert.equal(entry!.run_at, 'document_end');
    assert.equal(entry!.all_frames, false);
    assert.equal(entry!.world || 'ISOLATED', 'ISOLATED');
    assert.deepEqual(new Set(entry!.matches), new Set([
        'https://www.peakbagger.com/climber/climberedit.aspx*',
        'https://www.peakbagger.com/climber/ClimberEdit.aspx*',
        'https://peakbagger.com/climber/climberedit.aspx*',
        'https://peakbagger.com/climber/ClimberEdit.aspx*',
    ]));
    assert.deepEqual(bundleSources('content/profile-editor.js'), ['reports/report-editor.ts']);
});
