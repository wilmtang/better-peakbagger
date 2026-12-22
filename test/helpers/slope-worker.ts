// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { shadeRows, slopeField } from '../../src/maps/slope-grid.ts';
import type { OverlayTile } from '../../src/maps/map-overlay-providers.ts';

self.onmessage = ({data}: MessageEvent<{tile: OverlayTile; heights: Float32Array}>) => {
    const field = slopeField();
    shadeRows(data.tile, data.heights, field);
    self.postMessage(field, {transfer: [field.colors.buffer, field.angles.buffer]});
};
