// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — settings bridge for the MAIN-world GPX analyzer.
// Runs in the isolated world on ascent pages at document_start. The analyzer
// (page MAIN world) cannot touch chrome.storage, so it exchanges settings with
// this bridge over window.postMessage:
//   page -> bridge : { __bpb:true, dir:'toCS',   kind:'get' | 'set', patch }
//   bridge -> page : { __bpb:true, dir:'toPage', settings }
//                 or { __bpb:true, dir:'toPage', kind:'setResult',
//                      requestId, ok, settings?, message? }
// Successful snapshots also carry transport-only snapshotRevision and
// throughRequestId fields. They order bridge deliveries without becoming
// settings schema or storage fields.
// The bridge also pushes updated settings to the page whenever storage changes
// (options page, another tab), so the chart re-themes / re-units live.

import { settings as S, type SettingsData } from './settings.ts';
import { settingsSchema as Schema } from './settings-schema.ts';

type BridgeSnapshot = {
    revision: number;
    throughRequestId: number;
};

type BridgeDetail = {
    refreshId?: number;
    kind?: string;
    requestId?: number | null;
    ok?: boolean;
    message?: string;
};

type IncomingBridgeMessage = {
    refreshId?: unknown;
    __bpb?: unknown;
    dir?: unknown;
    kind?: unknown;
    requestId?: unknown;
    patch?: unknown;
};

// The page world may only write the settings the GPX Analyzer owns.
// Everything else — feature gates, capture privacy options, theme — stays
// writable solely from extension-owned surfaces (options page, popup).
const WRITABLE_KEYS = new Set([
    'units',
    'mapRouteColor', 'mapRouteCasingColor',
    'mapViewportWidth', 'mapViewportHeight',
    'mapLastLayer'
]);

// The page-world panel rolls its inline controls back on a rejected write.
// Carry a sentence it can show, so the analyzer matches what the options
// page says rather than snapping a control back in silence. The underlying
// exception is logged here, never sent: it is browser internals.
const WRITE_FAILED_MESSAGE = 'Settings couldn’t be saved. Try again.';
// A page-world write outside WRITABLE_KEYS is a bug in the caller, not a
// condition the user can act on, so the copy stays generic rather than
// naming a key or inviting a retry that would be refused identically.
const WRITE_REFUSED_MESSAGE = 'That setting can’t be changed from this page.';

let transportRevision = 0;
// Order pushes and successful writes by their original reservations. Reads
// can overlap a save without establishing whether it committed.
let latestMutationRevision = 0;
const nextTransportRevision = () => ++transportRevision;
const cleanRequestId = (value: unknown): number | null =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
const send = (
    settings: SettingsData | null,
    detail: BridgeDetail = {},
    snapshot: BridgeSnapshot | null = null,
): void => window.postMessage({
    __bpb: true,
    dir: 'toPage',
    ...detail,
    ...(settings && {
        settings,
        snapshotRevision: snapshot?.revision,
        throughRequestId: snapshot?.throughRequestId ?? 0,
    }),
}, location.origin);

window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data as IncomingBridgeMessage | null | undefined;
    if (!data || data.__bpb !== true || data.dir !== 'toCS') return;

    if (data.kind === 'get') {
        const snapshot: BridgeSnapshot = {
            revision: nextTransportRevision(),
            // The worker may still reject a write requested before this read.
            throughRequestId: 0,
        };
        // A confirmed snapshot gates summit requests. Leave passive fallback
        // rendering to the page client's timeout until a real read or push.
        const current = await S.requireCurrent().catch(() => null);
        const refreshId = cleanRequestId(data.refreshId);
        if (current) send(current, refreshId ? { refreshId } : {}, snapshot);
        else if (refreshId) send(null, { kind: 'refreshFailed', refreshId });
    } else if (data.kind === 'set' && data.patch && typeof data.patch === 'object') {
        const requestId = cleanRequestId(data.requestId);
        const patch: Record<string, unknown> = Object.fromEntries(
            Object.entries(data.patch as Record<string, unknown>).filter(([key]) => WRITABLE_KEYS.has(key)),
        );
        if (Object.hasOwn(patch, 'units')) {
            const trackPatch = Schema.trackUnitsPatch(patch.units);
            delete patch.units;
            Object.assign(patch, trackPatch);
        }
        // A patch with nothing writable left in it is refused, not ignored.
        // Staying silent left the page client's pending write to time out
        // and then blame a storage failure it never had — five seconds
        // after a decision this bridge made immediately.
        if (!Object.keys(patch).length) {
            send(null, {
                kind: 'setResult',
                requestId,
                ok: false,
                message: WRITE_REFUSED_MESSAGE
            });
            return;
        }
        const snapshot: BridgeSnapshot = {
            revision: nextTransportRevision(),
            throughRequestId: requestId ?? 0,
        };
        try {
            const next = await S.set(patch);
            if (snapshot.revision > latestMutationRevision) {
                latestMutationRevision = snapshot.revision;
                snapshot.revision = nextTransportRevision();
            }
            send(next, { kind: 'setResult', requestId, ok: true }, snapshot);
        } catch (error) {
            // The MAIN-world client keeps the last confirmed settings and
            // uses this response to roll back its optimistic controls.
            console.warn('Better Peakbagger: page-world settings write failed', error);
            send(null, {
                kind: 'setResult',
                requestId,
                ok: false,
                message: WRITE_FAILED_MESSAGE
            });
        }
    }
});

S.subscribe(settings => {
    latestMutationRevision = nextTransportRevision();
    send(settings, { kind: 'push' }, {
        revision: latestMutationRevision,
        // A push cannot acknowledge a pending page write.
        throughRequestId: 0,
    });
});
