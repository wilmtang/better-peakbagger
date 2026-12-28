// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Some tools write a track's local wall clock with a `Z` suffix, so a correct
// UTC conversion shows an 08:18 start as 00:18. The file carries no marker for
// this, and a real midnight start looks the same, so daylight can only justify
// a suggestion. Callers must never apply the shift without the user's choice.

import { mountainTime as MountainTime, type MountainZone } from '../time/mountain-time.ts';
import { sunPosition as SunPosition } from '../sun/sun-position.ts';

export interface LocalClockInput {
    readonly lat: number;
    readonly lon: number;
    readonly zone: MountainZone | null;
    readonly startMs: number;
    readonly endMs: number;
}

export interface LocalClockReading {
    // Add to a recorded instant to get the instant its digits name locally.
    readonly shiftMs: number;
}

const MINUTE_MS = 60_000;
const SAMPLES = 48;
// Civil twilight: above this most people travel without a headlamp.
const DARK_ELEVATION_DEG = -6;
// Ordinary alpine starts are up to about half dark. The notice questions
// someone's file, so missing a mislabelled one costs less than a false alarm.
const MIN_RECORDED_DARK = 0.55;
// A real winter night climb also looks partly dark when read as local time.
const MAX_LOCAL_DARK = 0.1;

const darkFraction = (lat: number, lon: number, startMs: number, endMs: number): number | null => {
    let dark = 0;
    for (let index = 0; index < SAMPLES; index++) {
        const ms = startMs + (endMs - startMs) * (index + 0.5) / SAMPLES;
        const sun = SunPosition.calculateInstant({ lat, lon, ms });
        if (!sun) return null;
        if (sun.elevationDeg < DARK_ELEVATION_DEG) dark++;
    }
    return dark / SAMPLES;
};

export const suggestLocalClock = ({ lat, lon, zone, startMs, endMs }: LocalClockInput): LocalClockReading | null => {
    if (!zone || !(startMs > 0) || !(endMs > startMs)) return null;
    // One shift for the whole track keeps every duration as recorded, even
    // when the trip crosses a daylight-saving change.
    const wall = new Date(startMs);
    if (!Number.isFinite(wall.getTime())) return null;
    const local = MountainTime.civilToInstant(
        zone,
        wall.toISOString().slice(0, 10),
        wall.getUTCHours() * 60 + wall.getUTCMinutes(),
    );
    if (!local) return null;
    const shiftMs = local.ms - Math.floor(startMs / MINUTE_MS) * MINUTE_MS;
    if (!shiftMs) return null;
    const recordedDark = darkFraction(lat, lon, startMs, endMs);
    if (recordedDark === null || recordedDark < MIN_RECORDED_DARK) return null;
    const localDark = darkFraction(lat, lon, startMs + shiftMs, endMs + shiftMs);
    return localDark !== null && localDark <= MAX_LOCAL_DARK ? Object.freeze({ shiftMs }) : null;
};
