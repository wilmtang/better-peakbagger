// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { BC_LAND_PERMISSION } from './canadian-land.ts';
import { initTileAccess } from './tile-access.ts';

initTileAccess({ provider: 'bc-land', permission: BC_LAND_PERMISSION, granted: 'BC_LAND_PERMISSION_GRANTED' });
