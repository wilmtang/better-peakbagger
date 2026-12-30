// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { STRAVA_PERMISSION } from './strava-heatmap.ts';
import { initTileAccess } from './tile-access.ts';

initTileAccess({ provider: 'strava-heatmap', permission: STRAVA_PERMISSION, granted: 'STRAVA_PERMISSION_GRANTED' });
