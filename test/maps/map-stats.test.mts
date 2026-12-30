// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { describeMapStats, findStatsSpot, slopeStatsStatus, statsZoomLabel, type MapStatsReading, type SlopeStats, type StatsBox } from '../../src/maps/map-stats.ts';
import { readTerrainStats } from '../../src/maps/map-layer-protocol.ts';

const slope = (patch: Partial<SlopeStats> = {}): SlopeStats => ({ source: 'aws', enabled: true, opacity: 60, covered: true, status: {}, ...patch });
const reading = (patch: Partial<MapStatsReading> = {}): MapStatsReading => ({ renderer: 'MapLibre · 3D', zoom: 16.25, camera: 15.25, pitch: 45, bearing: 315, width: 1024, height: 768, slope: slope(), ...patch });

test('a MapLibre view reports the 256 px zoom, the raw camera and how far slope tiles go', () => {
    const view = describeMapStats(reading());
    assert.equal(view.label, 'Map zoom'); assert.equal(view.zoom, '16.25');
    assert.deepEqual(view.rows, { renderer: 'MapLibre · 3D', camera: '15.25', angle: '45° / 315°', size: '1,024 × 768 px',
        source: 'AWS Terrain Tiles', status: 'Active · 60%', tiles: 'Up to zoom 15' });
    assert.equal(view.note, 'Zooming past 15 enlarges the shading without adding terrain detail.');
});

test('Leaflet omits the camera rows, and unknown readings are dashes rather than zero', () => {
    const flat = describeMapStats({ renderer: 'Leaflet', zoom: 12, width: 450, height: 450, slope: slope({ source: 'usgs' }) });
    assert.equal(flat.zoom, '12.00'); assert.equal(flat.rows.source, 'USGS 3DEP');
    assert.ok(!('camera' in flat.rows) && !('angle' in flat.rows));
    const waiting = describeMapStats(reading({ zoom: null, camera: null, pitch: null, bearing: null, width: null, height: null, slope: slope({ source: null }) }));
    assert.equal(waiting.zoom, '—');
    assert.deepEqual([waiting.rows.camera, waiting.rows.angle, waiting.rows.size, waiting.rows.source, waiting.rows.status], ['—', '— / —', '—', '—', '—']);
    assert.equal(waiting.note, '');
    assert.equal(statsZoomLabel({ zoom: NaN }), 'Zoom —'); assert.equal(statsZoomLabel({ zoom: -0.001 }), 'Zoom 0.00');
    assert.equal(describeMapStats(reading({ bearing: 359.7 })).rows.angle, '45° / 0°');
});

test('a basemap that cannot show slope offers only its own reliable zoom', () => {
    const regional = describeMapStats({ renderer: 'Leaflet', zoom: 5, native: true, width: 800, height: 400, slope: null });
    assert.equal(regional.label, 'Native zoom'); assert.equal(regional.zoom, '5.00');
    assert.equal(regional.note, 'Slope unavailable on this map');
    assert.ok(!('source' in regional.rows) && !('status' in regional.rows) && !('tiles' in regional.rows));
    assert.equal(statsZoomLabel({ zoom: 5, native: true }), 'Native zoom 5.00');
});

test('slope status follows the layer, with eligibility read from the exact zoom', () => {
    const now = 1_000_000, status = (patch: Partial<SlopeStats>, zoom: number | null = 14) => slopeStatsStatus(slope(patch), zoom, now);
    assert.equal(status({ covered: false, enabled: false }), 'Outside coverage');
    assert.equal(status({ enabled: false }), 'Off');
    assert.equal(status({ opacity: 0 }), 'Hidden at 0%');
    assert.equal(status({}, 10.49), 'Zoom in');
    assert.equal(status({}, 10.5), 'Active · 60%', '10.50 rounds up to the first slope zoom');
    assert.equal(status({}, 10.499), 'Zoom in', 'a value that displays as 10.50 can still be too far out');
    assert.equal(status({ status: { pending: true } }), 'Loading');
    assert.equal(status({ source: null }), 'Loading');
    assert.equal(status({ source: null, status: { error: true } }), 'Unavailable');
    assert.equal(status({ status: { error: true, retryAt: now + 1 } }), 'Service busy');
    assert.equal(status({ status: { error: true, retryAt: now } }), 'Unavailable');
    assert.equal(status({ status: { error: true, partial: true } }), 'Partial');
    for (const patch of [{ enabled: false }, { opacity: 0 }, { status: { error: true } }, { covered: false }]) {
        assert.equal(describeMapStats(reading({ slope: slope(patch) })).note, '', 'no detail note without visible shading');
    }
    assert.equal(describeMapStats(reading({ zoom: 15 })).note, '');
});

const area: StatsBox = { left: 100, top: 50, right: 900, bottom: 650 }, size = { width: 240, height: 280 };
test('Stats takes the first free corner from the upper right and slides past the controls there', () => {
    assert.deepEqual(findStatsSpot(area, size, []), { side: 'right', inset: 8, top: 8 });
    assert.deepEqual(findStatsSpot(area, size, [{ left: 700, top: 50, right: 900, bottom: 100 }]), { side: 'right', inset: 8, top: 56 });
    const column = { left: 850, top: 60, right: 890, bottom: 640 };
    assert.deepEqual(findStatsSpot(area, size, [column]), { side: 'right', inset: 56, top: 8 }, 'a button column is passed sideways');
    const right = { left: 500, top: 50, right: 900, bottom: 650 };
    assert.deepEqual(findStatsSpot(area, size, [right]), { side: 'left', inset: 8, top: 8 });
    const top = { left: 100, top: 50, right: 900, bottom: 340 };
    assert.deepEqual(findStatsSpot(area, size, [top]), { side: 'right', inset: 8, top: 296 });
    assert.equal(findStatsSpot(area, size, [{ left: 0, top: 0, right: 2000, bottom: 2000 }]), null);
    assert.equal(findStatsSpot({ left: 0, top: 0, right: 200, bottom: 200 }, size, []), null);
});

test('3D camera readings cross each boundary as bounded numbers only', () => {
    const good = { camera: 15.25, pitch: 45, bearing: -45, width: 1024.4, height: 768 };
    assert.deepEqual(readTerrainStats({ ...good, latitude: 46, url: 'https://example.com' }), { camera: 15.25, pitch: 45, bearing: 315, width: 1024, height: 768 });
    assert.deepEqual(readTerrainStats({ ...good, boxes: [[0, 0, .5, .5]] })!.boxes, [[0, 0, .5, .5]]);
    assert.deepEqual(readTerrainStats({ ...good, boxes: [[0, 0, 5, .5]] })!.boxes, []);
    for (const bad of [null, {}, { ...good, camera: NaN }, { ...good, camera: 40 }, { ...good, pitch: '45' }, { ...good, bearing: Infinity }, { ...good, width: 0 }, { ...good, height: 1e6 }]) {
        assert.equal(readTerrainStats(bad), null);
    }
});
