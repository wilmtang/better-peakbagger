// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { spawnSync } from 'node:child_process';

export interface BrowserLaunchGuardOptions {
    platform?: string;
    environment?: NodeJS.ProcessEnv;
    canRunMacOSLogHelp?: () => boolean;
}

function canRunMacOSLogHelp(): boolean {
    // The system utility checks Seatbelt before printing help. This probes the
    // effective sandbox even when Codex omits CODEX_SANDBOX. It reads no logs.
    const result = spawnSync('/usr/bin/log', ['help'], {
        encoding: 'utf8',
        timeout: 2000,
        env: { ...process.env, LC_ALL: 'C' },
    });
    return !result.error && !result.signal
        && /\busage:\s+log\s+<command>/i.test(result.stdout + result.stderr);
}

export function assertBrowserLaunchAllowed(browser: 'Chrome' | 'Firefox', {
    platform = process.platform,
    environment = process.env,
    canRunMacOSLogHelp: probe = canRunMacOSLogHelp,
}: BrowserLaunchGuardOptions = {}): void {
    if (platform !== 'darwin') return;
    if (environment.CODEX_SANDBOX !== 'seatbelt' && probe()) return;

    // Both browsers register with macOS even in headless mode. A sandboxed
    // launch can abort in _RegisterApplication and surface a crash dialog.
    throw Object.assign(new Error(
        `${browser} launch blocked because this macOS process is sandboxed or the sandbox check failed. `
        + 'Run browser checks from an approved process outside that sandbox. No browser was launched.',
    ), { code: browser === 'Firefox' ? 'BPB_FIREFOX_SANDBOX' : 'BPB_CHROME_SANDBOX' });
}

export function assertFirefoxLaunchAllowed(options?: BrowserLaunchGuardOptions): void {
    assertBrowserLaunchAllowed('Firefox', options);
}
