// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Peakbagger's peak feed answers a box 1° wide or 0.45° tall, or larger, with a
// valid but empty list (measured 2026-12-29). Every request stays below both, or
// an empty reply would read as ground without peaks.
export const PEAK_FEED_SPAN = { width: .99, height: .44 };
