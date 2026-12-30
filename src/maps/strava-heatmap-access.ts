// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { STRAVA_PERMISSION } from './strava-heatmap.ts';
import { initTileAccess } from './tile-access.ts';
import { createExperimentalLabel } from '../ui/experimental-mark.ts';

if (typeof document !== 'undefined') document.getElementById('strava-heatmap-experimental')?.append(createExperimentalLabel(document, 'stravaHeatmap'));
initTileAccess({ provider: 'strava-heatmap', permission: STRAVA_PERMISSION, granted: 'STRAVA_PERMISSION_GRANTED' });
