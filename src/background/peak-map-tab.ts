// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createPackagedPageMatcher } from './sender-policy.ts';
import { PEAK_MAP_PAGE } from '../maps/standalone/peak-map-path.ts';

export function createPeakMapTabOpener(ext: typeof chrome) {
    const isPopup = createPackagedPageMatcher(ext, ['popup/popup.html']);
    const page = ext.runtime.getURL(PEAK_MAP_PAGE);
    const opening = new Map<number, Promise<{ ok: boolean; tabId?: number }>>();
    return async (sender: chrome.runtime.MessageSender) => {
        if (!isPopup(sender)) return { ok: false };
        try {
            const { id: windowId } = await ext.windows.getCurrent();
            if (windowId === undefined) return { ok: false };
            const existing = opening.get(windowId);
            if (existing) return await existing;
            const operation = (async () => {
                const tabs = await ext.tabs.query({ windowId });
                const target = tabs.find(({ url, pendingUrl }) => (pendingUrl || url) === page);
                if (target?.id !== undefined) {
                    try {
                        await ext.tabs.update(target.id, { active: true });
                        return { ok: true, tabId: target.id };
                    } catch { /* The map tab closed after the query. */ }
                }
                const tab = await ext.tabs.create({ url: page, active: true, windowId });
                return { ok: true, tabId: tab.id };
            })();
            opening.set(windowId, operation);
            try { return await operation; } finally { opening.delete(windowId); }
        } catch { return { ok: false }; }
    };
}
