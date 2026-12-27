// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opens one fixed Settings section from a link that page-world or packaged
// code drew. The link only marks intent: the worker owns the destination and
// a trusted event supplies the one-use capability.

import { trustedAction } from './trusted-action.ts';

export interface SettingsLinkOptions {
    win: Window;
    selector: string;
    action: string;
    type: string;
    active(): boolean;
    onResult(ok: boolean): void;
}

export function installSettingsLink({ win, selector, action, type, active, onResult }: SettingsLinkOptions): () => void {
    const ext = globalThis.browser || globalThis.chrome;
    const open = async (event: MouseEvent): Promise<void> => {
        if (!event.isTrusted || !active()) return;
        const link = (event.target as { closest?: (query: string) => Element | null } | null)?.closest?.(selector);
        if (!link || event.type === 'auxclick' && event.button !== 1) return;
        event.preventDefault();
        const generation = crypto.randomUUID();
        const activation = await trustedAction.issue(ext, event, action, generation);
        const reply = activation && await ext.runtime.sendMessage<Record<string, unknown>, { ok?: boolean } | undefined>({
            type, generation, activationToken: activation.token,
            disposition: event.shiftKey ? 'new-window'
                : event.ctrlKey || event.metaKey || event.button === 1 ? 'background-tab' : 'foreground-tab',
        }).catch(() => null);
        if (active()) onResult(!!reply && reply.ok === true);
    };
    win.document.addEventListener('click', open, true);
    win.document.addEventListener('auxclick', open, true);
    return () => {
        win.document.removeEventListener('click', open, true);
        win.document.removeEventListener('auxclick', open, true);
    };
}
