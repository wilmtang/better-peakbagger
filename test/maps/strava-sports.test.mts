// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readStravaSports, stravaDrawOrder, stravaGroupNames, STRAVA_GROUPS, stravaPickBlocked, STRAVA_SPORT_LIMIT, toggleStravaSport } from '../../src/maps/strava-sports.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';

const pick = (selected: string[], ...ids: string[]) => ids.reduce((now, id) => toggleStravaSport(id, now), selected);
const SIX = ['sport_Hike', 'sport_TrailRun', 'sport_Run', 'sport_Walk', 'winter', 'ride'];

test('a saved choice starts at foot sports and keeps only real, non-overlapping tile sets', () => {
    assert.deepEqual(readStravaSports(), ['run']); assert.deepEqual(Schema.mapOverlayPreferences({ slope: 20 }).stravaSports, ['run']);
    assert.deepEqual(readStravaSports([]), [], 'nothing picked is a choice');
    assert.deepEqual(readStravaSports(['sport_Hike', 'water', 'run', 'all', '../x', 7]), ['run', 'water'], 'a group replaces its sports');
    for (const bad of [null, 'run', {}, Array(65).fill('run')]) assert.deepEqual(readStravaSports(bad), []);
    assert.equal(readStravaSports(STRAVA_GROUPS.flatMap(group => group.sports.map(sport => sport.id))).length, STRAVA_SPORT_LIMIT);
});

test('a group and its single sports replace each other', () => {
    assert.deepEqual(pick(['run', 'winter'], 'sport_Hike'), ['sport_Hike', 'winter']);
    assert.deepEqual(pick(['run'], 'sport_Hike', 'sport_Walk', 'run'), ['run']);
    assert.deepEqual(pick(['sport_Hike'], 'sport_Hike'), []); assert.deepEqual(pick(['run'], 'run'), []);
    assert.deepEqual(pick([], 'sport_RockClimbing'), ['sport_RockClimbing']);
});

test('no sequence of ticks passes the limit, and swapping inside a group always works', () => {
    assert.deepEqual(pick(SIX, 'water'), SIX); assert.equal(stravaPickBlocked('water', SIX), true);
    assert.deepEqual(pick(SIX, 'sport_BackcountrySki'), ['sport_Hike', 'sport_TrailRun', 'sport_Run', 'sport_Walk', 'sport_BackcountrySki', 'ride']);
    assert.equal(stravaPickBlocked('sport_NordicSki', pick(SIX, 'sport_BackcountrySki')), true);
    assert.deepEqual(pick(SIX, 'run', 'water'), ['run', 'winter', 'ride', 'water']);
    const ids = STRAVA_GROUPS.flatMap(group => [group.id, ...group.sports.map(sport => sport.id)]);
    let state = 1, selected: string[] = [];
    for (let step = 0; step < 5000; step++) {
        state = state * 48271 % 2147483647; const id = ids[state % ids.length], before = selected;
        selected = toggleStravaSport(id, before);
        assert.ok(selected.length <= STRAVA_SPORT_LIMIT); assert.deepEqual(readStravaSports(selected), selected);
        if (before.includes(id)) assert.equal(selected.length, before.length - 1, 'unticking always lowers the count');
    }
});

test('every listed sport has a place in the drawing order and a name', () => {
    for (const group of STRAVA_GROUPS) for (const id of [group.id, ...group.sports.map(sport => sport.id)]) assert.deepEqual(stravaDrawOrder([id]), [id]);
    assert.equal(stravaGroupNames(['water', 'sport_Hike', 'sport_Run', 'ride']), 'foot, cycling and water'); assert.equal(stravaGroupNames([]), '');
});
