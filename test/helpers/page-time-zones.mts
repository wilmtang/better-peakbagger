// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Publishes the built time zone borders in the test page, for suites that mount
// source modules there. Import it for its side effect.
import { evalBundle } from './fixture-dom.mts';

await evalBundle(globalThis as unknown as { eval(source: string): unknown }, 'vendor/time-zones.js');
