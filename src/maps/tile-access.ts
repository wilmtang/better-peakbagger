// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// The packaged Allow page behind a permissioned tile source. Firefox needs the
// click to happen on an extension page before it will ask the user.
export interface TileAccessExtension {
    permissions?: { request(permissions: chrome.permissions.Permissions): Promise<boolean> };
    tabs?: { sendMessage(tabId: number, message: unknown): Promise<unknown> };
}

export function initTileAccess({ provider, permission, granted, ext = globalThis.browser || globalThis.chrome }: {
    provider: string; permission: { origins: string[] }; granted: string; ext?: TileAccessExtension | null;
}): void {
    if (typeof document === 'undefined') return;
    const button = document.getElementById(`allow-${provider}`), status = document.getElementById(`${provider}-access-status`);
    if (!button || !status || !ext?.permissions) return;
    const permissions = ext.permissions;
    let busy = false, allowed = false;
    button.addEventListener('click', async event => {
        if (!event.isTrusted || busy) return;
        if (allowed) { globalThis.close(); return; }
        busy = true;
        button.setAttribute('aria-disabled', 'true');
        status.textContent = 'Waiting for the browser…';
        try {
            if (!await permissions.request(permission as chrome.permissions.Permissions)) {
                status.textContent = 'Access not granted. Try again.';
                return;
            }
            allowed = true;
            button.textContent = 'Return to map';
            status.textContent = 'Access enabled.';
            const tabId = Number(new URL(document.URL).searchParams.get('tab'));
            if (Number.isSafeInteger(tabId) && tabId > 0) {
                try { await ext.tabs?.sendMessage(tabId, { type: granted }); } catch { /* The map may have closed. */ }
            }
        } catch {
            status.textContent = 'Could not allow access. Try again.';
        } finally {
            busy = false;
            button.setAttribute('aria-disabled', 'false');
        }
    });
}
