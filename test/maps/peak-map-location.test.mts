// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { MAP_MAX_LATITUDE } from '../../src/maps/coordinate-parse.ts';
import { placeDistance } from '../../src/maps/standalone/place-search-model.ts';
import { LOCATION_START_NAME, coarsenFix, locationStart } from '../../src/maps/standalone/peak-map-start.ts';
import {
    LOCATION_MAXIMUM_AGE_MS, LOCATION_TIMEOUT_MS, createStartLocation, type LocationState,
} from '../../src/maps/standalone/peak-map-location.ts';

test('a fix snaps to the centre of a cell about 11 km across', () => {
    assert.deepEqual(coarsenFix(46.8516667, -121.7602778), { lat: 46.85, lon: -121.730301 });
    // Row edges are exact: 46.8 opens a row, 46.79999 is still in the one below.
    assert.equal(coarsenFix(46.8, 0)?.lat, 46.85);
    assert.equal(coarsenFix(46.79999, 0)?.lat, 46.75);
    assert.equal(coarsenFix(-0.00001, 0)?.lat, -0.05);
    assert.equal(coarsenFix(0, 0)?.lat, 0.05);
    // Every point of a cell gives the same centre, and none lies far from it.
    const centre = coarsenFix(47.6062, -122.3321)!;
    for (const [lat, lon] of [[47.6, -122.33], [47.6999, -122.3]]) assert.deepEqual(coarsenFix(lat, lon), centre);
    for (let i = 0; i < 2000; i++) {
        const lat = -80 + 160 * ((i * 7919) % 2000) / 2000, lon = -180 + 360 * ((i * 104729) % 2000) / 2000;
        const cell = coarsenFix(lat, lon)!;
        assert.ok(placeDistance({ lat, lon }, cell) < 9000, `${lat},${lon} stays within its cell`);
    }
});

test('cells keep their width at high latitudes and clamp to the map', () => {
    // At 70° a 0.1° longitude step would be 3.8 km; the step widens instead.
    const north = coarsenFix(70.01, 25.01)!;
    const east = coarsenFix(70.01, 25.01 + .1 / Math.cos(70.05 * Math.PI / 180))!;
    assert.ok(Math.abs(placeDistance(north, east) - 11_100) < 600);
    // The step caps at 1°, and rows beyond the map's limit clamp to it.
    assert.equal(coarsenFix(89.9, 10.2)?.lat, MAP_MAX_LATITUDE);
    assert.equal(coarsenFix(89.9, 10.2)?.lon, 10.5);
    assert.equal(coarsenFix(90, 10)?.lat, MAP_MAX_LATITUDE);
    assert.equal(coarsenFix(-90, 10)?.lat, -MAP_MAX_LATITUDE);
});

test('every cell is at least about 11 km wide, including the last one before 180°', () => {
    for (let row = -851; row < 851; row++) {
        const lat = (row + .5) / 10;
        const west = coarsenFix(lat, -180)!, east = coarsenFix(lat, 179.999999)!;
        const centres = new Set<number>();
        for (let lon = -180; lon < 180; lon += .05) centres.add(coarsenFix(lat, lon)!.lon);
        // Whole columns: the last column is as wide as the rest.
        const width = 360 / centres.size;
        assert.ok(Math.abs(west.lon - -180 - width / 2) < 1e-5, `row ${lat}: first column`);
        assert.ok(Math.abs(180 - east.lon - width / 2) < 1e-5, `row ${lat}: last column`);
        const km = placeDistance({ lat, lon: 0 }, { lat, lon: width }) / 1000;
        assert.ok(km >= 10.5 || width === 1, `row ${lat}: ${km.toFixed(1)} km`);
    }
});

test('cells wrap at the antimeridian', () => {
    const east = coarsenFix(-16.5, 179.99)!, west = coarsenFix(-16.5, -180)!;
    for (const cell of [east, west]) assert.ok(cell.lon >= -180 && cell.lon < 180);
    assert.deepEqual(coarsenFix(-16.5, 180), west, '180° and -180° are one meridian');
    assert.ok(placeDistance(east, { lat: -16.5, lon: 179.99 }) < 9000);
});

test('impossible fixes are rejected and only the cell leaves the module', () => {
    for (const [lat, lon] of [[NaN, 0], [0, Infinity], [91, 0], [0, 181], ['46', 0], [null, 0]]) {
        assert.equal(coarsenFix(lat, lon), null, `${lat},${lon}`);
    }
    assert.deepEqual(locationStart(46.8516667, -121.7602778),
        { point: { lat: 46.85, lon: -121.730301 }, source: 'location', name: LOCATION_START_NAME });
    assert.equal(locationStart(91, 0), null);
});

type Success = (position: GeolocationPosition) => void;
type Failure = (error: GeolocationPositionError) => void;

function fakes({ permission = 'prompt' as PermissionState | null } = {}) {
    const calls: { success: Success; failure: Failure; options: PositionOptions | undefined }[] = [];
    const listeners = new Set<() => void>();
    const status = {
        state: permission ?? 'prompt',
        addEventListener: (_: string, listener: () => void) => { listeners.add(listener); },
        removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener); },
    };
    const changes: [LocationState, unknown][] = [];
    const geolocation = { getCurrentPosition(success: Success, failure?: Failure | null, options?: PositionOptions) {
        calls.push({ success, failure: failure!, options });
    } };
    const permissions = permission === null ? null : { query: async () => status as unknown as PermissionStatus };
    let allowedAtOpen = 0;
    const location = createStartLocation({ geolocation, permissions, onChange: (state, start) => changes.push([state, start]),
        onAllowedAtOpen: () => { allowedAtOpen++; } });
    const position = (latitude: number, longitude: number) => ({ coords: { latitude, longitude, accuracy: 5, altitude: 12,
        altitudeAccuracy: 1, heading: 90, speed: 2 }, timestamp: 1 }) as unknown as GeolocationPosition;
    const error = (code: number) => ({ code }) as GeolocationPositionError;
    const setPermission = (state: PermissionState) => { status.state = state; for (const listener of listeners) listener(); };
    return { calls, changes, listeners, location, position, error, setPermission, allowedAtOpen: () => allowedAtOpen };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('only a permission granted before the page opened is reported, once', async () => {
    const granted = fakes({ permission: 'granted' });
    assert.equal(granted.allowedAtOpen(), 0);
    await settle();
    assert.equal(granted.allowedAtOpen(), 1);
    granted.setPermission('prompt'); granted.setPermission('granted');
    assert.equal(granted.allowedAtOpen(), 1);

    for (const permission of ['prompt', 'denied', null] as const) {
        const other = fakes({ permission });
        await settle();
        if (permission) other.setPermission('granted');
        assert.equal(other.allowedAtOpen(), 0, `${permission} at open`);
    }

    const clicked = fakes({ permission: 'granted' });
    clicked.location.request();
    await settle();
    assert.equal(clicked.allowedAtOpen(), 0, 'a click already under way stays the only read');

    const disposed = fakes({ permission: 'granted' });
    disposed.location.dispose();
    await settle();
    assert.equal(disposed.allowedAtOpen(), 0);
});

test('location is read once per request, with coarse options', async () => {
    const { calls, changes, location, position } = fakes({ permission: 'granted' });
    await settle();
    assert.equal(calls.length, 0, 'the module starts no read itself');
    assert.equal(location.state, 'idle');
    assert.equal(location.request(), true);
    assert.equal(location.request(), false, 'a second click while locating does nothing');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.options, { enableHighAccuracy: false, maximumAge: LOCATION_MAXIMUM_AGE_MS, timeout: LOCATION_TIMEOUT_MS });
    calls[0]!.success(position(46.8516667, -121.7602778));
    assert.deepEqual(changes, [['locating', null],
        ['located', { point: { lat: 46.85, lon: -121.730301 }, source: 'location', name: LOCATION_START_NAME }]]);
    assert.equal(LOCATION_TIMEOUT_MS, 10_000);
    assert.equal(LOCATION_MAXIMUM_AGE_MS, 1_800_000);
});

test('a fix arriving after cancel, clear or dispose is dropped', async () => {
    for (const drop of ['cancel', 'clear', 'dispose'] as const) {
        const { calls, changes, location, position } = fakes();
        await settle();
        location.request();
        location[drop]();
        calls[0]!.success(position(1, 1));
        calls[0]!.failure({ code: 2 } as GeolocationPositionError);
        assert.deepEqual(changes, drop === 'dispose' ? [['locating', null]] : [['locating', null], ['idle', null]], drop);
        assert.equal(location.request(), drop !== 'dispose', `${drop} leaves the button usable`);
    }
    // cancel keeps an applied fix; clear (another start choice) drops it.
    const { calls, location, position } = fakes();
    location.request(); calls[0]!.success(position(1, 1));
    location.cancel();
    assert.equal(location.state, 'located');
    location.clear();
    assert.equal(location.state, 'idle');
});

test('errors leave the button for a retry; a remembered block replaces it', async () => {
    const { calls, location, error, position, setPermission, listeners } = fakes();
    await settle();
    location.request(); calls[0]!.failure(error(3));
    assert.equal(location.state, 'failed');
    location.request(); calls[1]!.failure(error(1));
    assert.equal(location.state, 'refused', 'a refusal the browser does not remember allows a retry');
    location.request();
    setPermission('denied');
    assert.equal(location.state, 'denied');
    calls[2]!.success(position(1, 1));
    assert.equal(location.state, 'denied', 'a block drops the pending read');
    assert.equal(location.request(), false);
    setPermission('prompt');
    assert.equal(location.state, 'idle', 'unblocking in browser settings offers the button again');
    location.dispose();
    assert.equal(listeners.size, 0, 'dispose removes the permission listener');
});

test('a block known at load, missing APIs and throwing reads', async () => {
    const blocked = fakes({ permission: 'denied' });
    await settle();
    assert.equal(blocked.location.state, 'denied');
    assert.equal(blocked.location.request(), false);
    assert.equal(blocked.calls.length, 0);

    const noPermissions = fakes({ permission: null });
    await settle();
    assert.equal(noPermissions.location.state, 'idle');

    const missing = createStartLocation({ geolocation: undefined, permissions: undefined, onChange: () => assert.fail() });
    assert.equal(missing.state, 'unsupported');
    assert.equal(missing.request(), false);

    const states: LocationState[] = [];
    const throwing = createStartLocation({
        geolocation: { getCurrentPosition() { throw new Error('blocked by policy'); } },
        permissions: { query: () => Promise.reject(new TypeError('unsupported name')) },
        onChange: state => states.push(state),
    });
    await settle();
    assert.equal(throwing.request(), true);
    assert.deepEqual(states, ['locating', 'failed']);

    const late = fakes({ permission: 'denied' });
    late.location.dispose();
    await settle();
    assert.equal(late.listeners.size, 0, 'a query answered after dispose adds no listener');
    assert.deepEqual(late.changes, []);
});

test('a block discovered by the first permission query drops an already pending fix', async () => {
    const { calls, changes, location, position } = fakes({ permission: 'denied' });
    assert.equal(location.request(), true, 'the permission query has not answered yet');
    await settle();
    assert.equal(location.state, 'denied');
    calls[0]!.success(position(1, 1));
    assert.deepEqual(changes, [['locating', null], ['denied', null]]);
});
