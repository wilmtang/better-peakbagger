// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Publishes the built time zone borders, as the manifest does ahead of every
// script that needs a mountain's clock. Import it for its side effect.
import { runInThisContext } from 'node:vm';

import { timeZoneScript } from '../../scripts/time-zone-borders.mts';

runInThisContext(await timeZoneScript(), { filename: 'vendor/time-zones.js' });
