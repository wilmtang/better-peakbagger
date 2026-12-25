// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { settings, type SettingsData } from '../settings/settings.ts';
import { experimentalFeatureEnabled } from '../settings/experimental-features.ts';
import { createVisibleDeadline } from '../ui/visible-deadline.ts';
import { MAPTOOLKIT_BASEMAP, NATIVE_MAP_ACTIVE, NATIVE_PICKER_READY } from './vector-basemap.ts';

type MapWindow = Window & typeof globalThis;

// The native picker belongs to MasterMap, regardless of the subject in
// its t parameter. Full Screen can also host the picker directly.
function isMapPage(win: MapWindow) {
    try {
        if (win === win.top) return /^\/map\/(mastermap|bigmap)\.aspx$/i.test(win.location.pathname);
        return win.parent === win.top && win.location.origin === win.parent.location.origin
            && /^\/map\/mastermap\.aspx$/i.test(win.location.pathname)
            && win.frameElement?.matches('iframe[src*="MasterMap.aspx" i]');
    } catch { return false; }
}

// Only the isolated MasterMap bridge sees both the trusted picker event and
// the actual renderer. Never infer a choice from the initial menu, a page
// message, or another tab's settings push.
export function createBasemapMemory(win: MapWindow, restoreVector: (picker: HTMLSelectElement) => void) {
    if (!isMapPage(win)) return null;
    const picker = () => win.document.querySelector<HTMLSelectElement>('select#selmap');
    const probe = (target: HTMLElement, type: string) => !target.dispatchEvent(new win.Event(type, { cancelable: true }));
    let current: SettingsData | undefined;
    let restoring = true;
    let pending: { id: string; chosenAt: number } | undefined;
    let stopWatching: (() => void) | undefined;
    let retry: number | undefined;
    let deadline: ReturnType<typeof createVisibleDeadline> | undefined;
    const observer = new win.MutationObserver(() => restore());
    const stopRestore = () => {
        restoring = false;
        observer.disconnect();
        win.clearTimeout(retry);
        deadline?.clear();
    };
    const cancel = () => {
        stopRestore();
        pending = undefined;
        stopWatching?.();
        stopWatching = undefined;
    };
    const restore = () => {
        if (!restoring || !current?.rememberMapLayer || !isMapPage(win)) return;
        observer.disconnect();
        win.clearTimeout(retry);
        const select = picker();
        const vector = current.rememberedAscentMaptoolkit && experimentalFeatureEnabled(current, 'maptoolkit');
        const code = vector ? MAPTOOLKIT_BASEMAP.code : current.mapLastLayer;
        if (!code || (!select && win.document.querySelector('iframe[src*="MasterMap.aspx" i]'))) { stopRestore(); return; }
        deadline ??= createVisibleDeadline(win.document, 30000, stopRestore);
        if (!select || select.matches(':disabled') || !Array.from(select.options).some(option => option.value === code && !option.matches(':disabled'))
            || (vector && !select.dataset.bpbVectorMap)) {
            // Once the menu exists, a missing regional option should not
            // make every tile arriving elsewhere on the map rescan it.
            observer.observe(select || win.document.documentElement, {
                childList: true, subtree: true, attributeFilter: ['value', 'disabled', 'data-bpb-vector-map'],
            });
            if (select?.parentElement) observer.observe(select.parentElement, { childList: true });
            return;
        }
        // Assigning an onchange property is invisible to MutationObserver.
        // Wait for the real switch and map, and let the site's load handler finish.
        if (win.document.readyState !== 'complete' || !probe(select, NATIVE_PICKER_READY)) {
            retry = win.setTimeout(restore, 100);
            return;
        }
        stopRestore();
        if (vector) {
            restoreVector(select);
        } else {
            // Session history may restore the menu without switching the tiles.
            select.value = code;
            select.dispatchEvent(new win.Event('change', { bubbles: true }));
        }
    };
    const unsubscribe = settings.subscribe(next => {
        // A push acknowledging a previous native pick can arrive during
        // the next vector load. Only opt-out cancels that pending save.
        if (!next.rememberMapLayer) cancel();
        else if (current && (next.mapLastLayer !== current.mapLastLayer
            || next.rememberedAscentMaptoolkit !== current.rememberedAscentMaptoolkit)) stopRestore();
        current = next;
    });
    void settings.requireCurrent().then(snapshot => {
        current ??= snapshot;
        restore();
    }, cancel);
    const save = (patch: Partial<SettingsData>, mapChoiceAt: number) => {
        if (current?.rememberMapLayer === false || !isMapPage(win)) return;
        void settings.set(patch, { mapChoiceAt }).catch(error => console.warn('Better Peakbagger: could not remember the map layer', error));
    };
    const watchNative = (select: HTMLSelectElement, chosenAt: number) => {
        const code = select.value;
        const commit = () => {
            cancel();
            if (picker() === select && select.value === code) save({ mapLastLayer: code }, chosenAt);
        };
        if (!code.startsWith('L_')) {
            // Google and Bing cover Leaflet with a separate provider map.
            const task = win.setTimeout(() => {
                if (probe(select, NATIVE_MAP_ACTIVE)) commit();
            }, 0);
            stopWatching = () => win.clearTimeout(task);
            return;
        }
        // Capture precedes MapChange. Neither old tiles, failed images nor
        // extension overlays in other panes prove the new basemap loaded.
        const tiles = '.leaflet-tile-pane img.leaflet-tile';
        const loaded = (event: Event) => {
            const tile = event.target;
            if (tile instanceof win.HTMLImageElement && tile.matches(tiles) && tile.naturalWidth && probe(tile, NATIVE_MAP_ACTIVE)) commit();
        };
        win.document.addEventListener('load', loaded, true);
        const limit = createVisibleDeadline(win.document, 20000, cancel);
        stopWatching = () => {
            limit.clear();
            win.document.removeEventListener('load', loaded, true);
        };
    };
    return {
        choose(control: HTMLElement, vector: boolean) {
            const select = picker();
            if (!select || (control !== select && !(control.matches('.bpb-vector-status button[data-bpb-vector-map]')
                && control.dataset.bpbVectorMap === select.dataset.bpbVectorMap))) return;
            cancel();
            if (current?.rememberMapLayer === false) return;
            if (vector) {
                const id = select.dataset.bpbVectorMap;
                if (id) pending = { id, chosenAt: Date.now() };
            } else if (control === select) {
                watchNative(select, Date.now());
            }
        },
        painted(id: string, slot: HTMLElement | null | undefined) {
            if (pending?.id !== id || !slot) return;
            const { chosenAt } = pending;
            pending = undefined;
            const select = picker();
            if (select?.dataset.bpbVectorMap !== id || select.value !== MAPTOOLKIT_BASEMAP.code) return;
            // A real renderer bitmap is necessary but Leaflet can reject it
            // during a zoom or fail to transfer it to the visible canvas.
            const shown = new win.MutationObserver(() => {
                if (slot.hidden || select.value !== MAPTOOLKIT_BASEMAP.code) { cancel(); return; }
                if (slot.style.opacity !== '1' || select.hasAttribute('aria-busy')) return;
                cancel();
                if (slot.isConnected && picker() === select && select.dataset.bpbVectorMap === id) {
                    save({ rememberedAscentMaptoolkit: true }, chosenAt);
                }
            });
            shown.observe(slot, { attributeFilter: ['style', 'hidden'] });
            stopWatching = () => shown.disconnect();
        },
        cancel,
        dispose() { cancel(); unsubscribe(); },
    };
}
