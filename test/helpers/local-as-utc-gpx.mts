// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Synthetic day trip with the clock shape of ascent 1650074: an 08:18 PST
// start, 11:06 summit and 16:51 finish whose local digits were saved as UTC.
const START = Date.UTC(2021, 1, 20, 8, 18);
const UP = 168, TOTAL = 513, STEP = 3;
const points = Array.from({ length: TOTAL / STEP + 1 }, (_, index) => {
    const minute = index * STEP;
    const climbed = minute <= UP ? minute / UP : (TOTAL - minute) / (TOTAL - UP);
    return { lat: 47.38 + climbed * 0.04, ele: 800 + climbed * 600, time: new Date(START + minute * 60_000).toISOString() };
});

const segment = `<trkseg>${points.map(({ lat, ele, time }) =>
    `<trkpt lat="${lat.toFixed(6)}" lon="-121.37"><ele>${ele.toFixed(1)}</ele><time>${time}</time></trkpt>`).join('')}</trkseg>`;
// Far away and two days earlier, so the analyzer excludes it from its default view.
const strayPoint = `<trkseg><trkpt lat="48.9" lon="-122"><ele>133</ele><time>${new Date(START - 56 * 3_600_000).toISOString()}</time></trkpt></trkseg>`;

export const localAsUtcGpx = `<gpx><trk>${segment}</trk></gpx>`;
export const localAsUtcWithStrayPointGpx = `<gpx><trk>${strayPoint}${segment}</trk></gpx>`;
