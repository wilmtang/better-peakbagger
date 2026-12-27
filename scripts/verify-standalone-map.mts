// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { runDomTier } from './dom-tier.mts';
import { standaloneGpuSuite } from '../test/dom/maps/standalone-peak-map.dom.mts';

for (const option of ['--scale', '--jobs']) {
    if (process.argv.includes(option)) throw new Error(`Standalone map verification does not accept ${option}.`);
}
await runDomTier(process.argv.slice(2), [standaloneGpuSuite], undefined, { hardwareWebGL: true });
