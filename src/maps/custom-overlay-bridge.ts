// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import {
    readCustomRegistry,
    CUSTOM_REGISTRY_KEY,
    CUSTOM_PREFERENCES_KEY,
    CUSTOM_LIMITS,
} from './custom-overlay-schema.ts';
import { readOverlayOrder } from './map-overlay-order.ts';
import { createPageLifecycle } from '../ui/page-lifecycle.ts';
import { trustedAction } from '../ui/trusted-action.ts';
import { installSettingsLink } from '../ui/settings-link.ts';
import { trustedActions as TrustedActions } from '../background/trusted-actions.ts';
import { createCustomParser } from './custom-overlay-parser.ts';
import type { CustomParseRequest } from './custom-overlay-data.ts';

interface RefreshRequest {
    requestId: string;
    id: string;
    revision: number;
    mapId: string | undefined;
    intent: string | undefined;
}

interface BridgeReply {
    ok?: boolean;
    registry?: unknown;
    preferences?: unknown;
}

interface BridgeMessageData {
    __bpbCustomOverlays?: unknown;
    dir?: unknown;
    token?: unknown;
    type?: unknown;
    detail?: unknown;
    requestId?: unknown;
    reply?: unknown;
    message?: unknown;
    mapId?: unknown;
    job?: unknown;
    order?: unknown;
}

// Long enough for a second order to wait out the first one's 10-second deadline.
const MENU_USE_MS = 15000;
const MENU_USE = ['pointerdown', 'pointerup', 'click', 'keydown'] as const;

const closestElement = (target: EventTarget | null, selector: string): HTMLElement | null =>
    (target as { closest?: (query: string) => HTMLElement | null } | null)?.closest?.(selector) ?? null;

export function installCustomOverlayBridge(win: Window = window, { packagedPage = false } = {}): { dispose: () => void } {
    const ext = globalThis.browser || globalThis.chrome;
    const tag = '__bpbCustomOverlays';
    const token = crypto.randomUUID();
    let frame: HTMLIFrameElement | null = null;
    let active = true;
    let ready = false;
    let menuUsed = -Infinity;
    const waiting: Record<string, unknown>[] = [];
    const jobs = new Map<string, AbortController | true>();
    const localParser = packagedPage ? createCustomParser(ext.runtime.getURL('custom-overlay/worker.js')) : null;
    const maps = new Set<string>();
    const revisions = new Map<string, number>();
    const refreshes = new Map<HTMLElement, RefreshRequest>();
    const url = ext.runtime.getURL(`custom-overlay/editor.html#${token}`);
    const target = new URL(url);
    const origin = `${target.protocol}//${target.host}`;

    const post = (detail: Record<string, unknown>): void => {
        if (active) win.postMessage({ [tag]: true, dir: 'toPage', ...detail }, win.location.origin);
    };
    const send = (detail: Record<string, unknown>): void => {
        if (ready) frame?.contentWindow?.postMessage({ [tag]: true, token, ...detail }, origin);
        else waiting.push(detail);
    };
    const ensure = (): void => {
        if (frame) return;
        const nextFrame = win.document.createElement('iframe');
        frame = nextFrame;
        nextFrame.src = url;
        nextFrame.title = 'Custom map overlays';
        nextFrame.setAttribute('aria-hidden', 'true');
        nextFrame.tabIndex = -1;
        nextFrame.style.cssText = 'position:fixed;width:1px;height:1px;left:-100px;top:-100px;border:0;visibility:hidden;pointer-events:none';
        nextFrame.addEventListener('load', () => nextFrame.contentWindow?.postMessage({ [tag]: true, token, type: 'hello' }, origin));
        win.document.documentElement.append(nextFrame);
    };
    const announce = async (mapId: string): Promise<void> => {
        const owner = (revisions.get(mapId) || 0) + 1;
        revisions.set(mapId, owner);
        try {
            const reply = await ext.runtime.sendMessage<Record<string, unknown>, BridgeReply | undefined>({
                type: 'CUSTOM_OVERLAYS_GET',
                mapId,
            });
            if (active && owner === revisions.get(mapId)) {
                post({
                    type: 'registry',
                    mapId,
                    registry: reply?.ok ? readCustomRegistry(reply.registry) : null,
                    preferences: reply?.preferences,
                    settingsUrl: ext.runtime.getURL('options/options.html#custom-map-layers'),
                });
            }
        } catch {
            if (active && owner === revisions.get(mapId)) post({ type: 'registry', mapId, registry: null });
        }
    };
    const receive = (event: MessageEvent): void => {
        const data = event.data as (BridgeMessageData & Record<string, unknown>) | null | undefined;
        if (!data?.[tag] || !active) return;
        if (event.source === frame?.contentWindow && event.origin === origin && data.token === token) {
            if (data.type === 'ready') {
                ready = true;
                for (const detail of waiting.splice(0)) send(detail);
            } else if (data.type === 'preview' || data.type === 'previewEnd' || data.type === 'task') {
                if (data.detail && typeof data.detail === 'object') post(data.detail as Record<string, unknown>);
            } else if (data.type === 'parsed') {
                if (typeof data.requestId === 'string') jobs.delete(data.requestId);
                post({ type: 'parsed', requestId: data.requestId, reply: data.reply });
            }
            return;
        }
        if (event.source !== win || event.origin !== win.location.origin || data.dir !== 'toCS') return;
        if (data.type === 'privateGet' || data.type === 'privateCancel') {
            const message = data.message as {
                requestId?: unknown;
                id?: unknown;
                revision?: unknown;
                resource?: unknown;
                coordinates?: unknown;
            } | null | undefined;
            if (!message || typeof message.requestId !== 'string' || message.requestId.length > 80) return;
            const messageType = data.type === 'privateGet' ? 'CUSTOM_PRIVATE_GET' : 'CUSTOM_PRIVATE_CANCEL';
            const requestId = message.requestId;
            void ext.runtime.sendMessage({
                type: messageType,
                id: message.id,
                revision: message.revision,
                resource: message.resource,
                coordinates: message.coordinates,
                requestId,
            }).then(reply => {
                if (messageType === 'CUSTOM_PRIVATE_GET') post({ type: 'privateReply', requestId, reply });
            }).catch(() => post({ type: 'privateReply', requestId, reply: { ok: false } }));
            return;
        }
        if (data.type === 'get' && typeof data.mapId === 'string'
            && /^[a-z0-9-]{1,80}$/i.test(data.mapId) && (maps.has(data.mapId) || maps.size < 32)) {
            maps.add(data.mapId);
            void announce(data.mapId);
        }
        if (data.type === 'arrange' && typeof data.mapId === 'string' && maps.has(data.mapId)
            && typeof data.requestId === 'string' && data.requestId.length < 100) {
            const { mapId, requestId } = data, order = readOverlayOrder(data.order);
            if (!order) return;
            if (Date.now() - menuUsed > MENU_USE_MS) { post({ type: 'arranged', mapId, requestId, ok: false }); return; }
            void ext.runtime.sendMessage<Record<string, unknown>, BridgeReply | undefined>({ type: 'CUSTOM_OVERLAYS_ARRANGE', order })
                .then(reply => reply?.ok === true, () => false)
                .then(ok => post({ type: 'arranged', mapId, requestId, ok }));
        }
        const job = data.job as { bytes?: unknown } | null | undefined;
        if (data.type === 'parse' && typeof data.requestId === 'string' && data.requestId.length < 100
            && !jobs.has(data.requestId) && job?.bytes instanceof ArrayBuffer && job.bytes.byteLength <= CUSTOM_LIMITS.geojson && jobs.size < 64) {
            const requestId = data.requestId;
            if (localParser) {
                const controller = new AbortController(); jobs.set(requestId, controller);
                void localParser.parse(job as CustomParseRequest, controller.signal).then(
                    value => ({ ok: true, value }), () => ({ ok: false }),
                ).then(reply => { if (jobs.get(requestId) === controller) { jobs.delete(requestId); post({ type: 'parsed', requestId, reply }); } });
            } else {
                ensure(); jobs.set(requestId, true); send({ type: 'parse', requestId, job });
            }
        }
        if (data.type === 'cancelParse') {
            if (typeof data.requestId === 'string') {
                const owner = jobs.get(data.requestId); if (owner !== true) owner?.abort();
                jobs.delete(data.requestId);
            }
            if (frame) send({ type: 'cancelParse', requestId: data.requestId });
        }
        if (data.type === 'taskReply') send({ type: 'taskReply', requestId: data.requestId, reply: data.reply });
    };
    const announceAll = (): void => { for (const mapId of maps) void announce(mapId); };
    const approve = async (event: Event): Promise<void> => {
        const control = closestElement(event.target, '[data-bpb-private-layer]');
        if (!control || !active || !event.isTrusted) return;
        event.preventDefault();
        const generation = crypto.randomUUID();
        const action = TrustedActions.ACTIONS.CUSTOM_LAYER_ACCESS;
        const activation = await trustedAction.issue(ext, event, action, generation);
        if (!activation) return;
        await ext.runtime.sendMessage({
            type: 'CUSTOM_PRIVATE_OPEN',
            id: control.dataset.bpbPrivateLayer,
            revision: Number(control.dataset.revision),
            generation,
            activationToken: activation.token,
        }).catch(() => {});
    };
    const refresh = async (event: Event): Promise<void> => {
        const control = closestElement(event.target, '[data-bpb-custom-refresh]');
        if (!control?.dataset.bpbCustomRefresh || !active || !event.isTrusted) return;
        event.preventDefault();
        if (refreshes.has(control) || control.getAttribute('aria-disabled') === 'true') return;
        const requestId = crypto.randomUUID();
        const id = control.dataset.bpbCustomRefresh;
        const revision = Number(control.dataset.revision);
        const mapId = control.dataset.mapId;
        const request: RefreshRequest = { requestId, id, revision, mapId, intent: control.dataset.intent };
        refreshes.set(control, request);
        control.setAttribute('aria-disabled', 'true');
        post({ type: 'refreshPending', ...request });
        let reply: BridgeReply | undefined;
        try {
            const generation = requestId;
            const action = TrustedActions.ACTIONS.CUSTOM_LAYER_REFRESH;
            const activation = await trustedAction.issue(ext, event, action, generation);
            if (!activation || !active || refreshes.get(control) !== request) return;
            reply = await ext.runtime.sendMessage<Record<string, unknown>, BridgeReply | undefined>({
                type: 'CUSTOM_PRIVATE_REFRESH',
                ...request,
                generation,
                activationToken: activation.token,
            });
        } catch {
            reply = { ok: false };
        } finally {
            if (refreshes.get(control) === request) {
                refreshes.delete(control);
                if (active) post({ type: 'refreshReply', ...request, reply: reply || { ok: false } });
            }
        }
    };
    win.document.addEventListener('click', approve, true);
    win.document.addEventListener('click', refresh, true);
    const change = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
        if (area === 'local' && (changes[CUSTOM_REGISTRY_KEY] || changes[CUSTOM_PREFERENCES_KEY])) announceAll();
    };
    win.addEventListener('message', receive);
    const removeSettingsLink = installSettingsLink({ win, selector: 'a[data-bpb-custom-settings]', active: () => active,
        action: TrustedActions.ACTIONS.CUSTOM_LAYER_SETTINGS, type: 'OPEN_CUSTOM_LAYER_SETTINGS',
        onResult: ok => { if (!ok) post({ type: 'settingsError', message: 'Settings could not be opened. Try again.' }); } });
    ext.storage.onChanged.addListener(change);
    const opacity = (event: Event): void => {
        if (!event.isTrusted || !active) return;
        const slider = closestElement(event.target, '[data-bpb-custom-opacity]') as HTMLInputElement | null;
        if (!slider) return;
        void ext.runtime.sendMessage({
            type: 'CUSTOM_OVERLAYS_OPACITY',
            id: slider.dataset.bpbCustomOpacity,
            opacity: Number(slider.value),
        });
    };
    win.document.addEventListener('change', opacity, true);
    // The page asks to save an order, so only someone using the menu can cause it.
    const menuUse = (event: Event): void => {
        if (event.isTrusted && closestElement(event.target, '.bpb-map-layers')) menuUsed = Date.now();
    };
    for (const type of MENU_USE) win.document.addEventListener(type, menuUse, true);
    const lifecycle = createPageLifecycle({
        ownerWindow: win,
        onSuspend() {
            active = false;
            refreshes.clear();
            for (const [id, owner] of jobs) {
                if (owner === true) send({ type: 'cancelParse', requestId: id }); else owner.abort();
            }
            jobs.clear();
        },
        onResume() {
            active = true;
            announceAll();
        },
        onDispose() {
            active = false;
            refreshes.clear();
            jobs.clear(); localParser?.dispose();
            frame?.remove();
            win.removeEventListener('message', receive);
            win.document.removeEventListener('click', approve, true);
            win.document.removeEventListener('click', refresh, true);
            removeSettingsLink();
            win.document.removeEventListener('change', opacity, true);
            for (const type of MENU_USE) win.document.removeEventListener(type, menuUse, true);
            ext.storage.onChanged.removeListener(change);
        },
    });
    return { dispose: lifecycle.dispose };
}
