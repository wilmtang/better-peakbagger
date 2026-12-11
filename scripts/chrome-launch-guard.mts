// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { assertBrowserLaunchAllowed, type BrowserLaunchGuardOptions } from './browser-launch-guard.mts';

// Headless Chrome still registers with macOS. Codex's Seatbelt sandbox can
// abort that registration and provoke a visible system crash dialog.
export function assertChromeLaunchAllowed(options?: BrowserLaunchGuardOptions): void {
    assertBrowserLaunchAllowed('Chrome', options);
}
