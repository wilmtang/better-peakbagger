// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { settings, type SettingsData } from '../settings/settings.ts';
import { MAPTOOLKIT_BASEMAP } from './vector-basemap.ts';

type MapWindow = Window & typeof globalThis;

// The native picker belongs to MasterMap, regardless of the subject in
// its t parameter. Full Screen can also host the picker directly.
function mapContext(win: MapWindow) {
    try {
        if (win === win.top) {
            if (/^\/map\/mastermap\.aspx$/i.test(win.location.pathname)) return 'map';
            // A BigMap wrapper leaves restoration to its own MasterMap frame.
            return /^\/map\/bigmap\.aspx$/i.test(win.location.pathname) && win.document.querySelector('select#selmap') ? 'map' : null;
        }
        if (win.parent !== win.top || win.location.origin !== win.parent.location.origin
            || !/^\/map\/mastermap\.aspx$/i.test(win.location.pathname)
            || !win.frameElement?.matches('iframe[src*="MasterMap.aspx" i]')) return null;
        // Older Maptoolkit choices only authorized automatic ascent loads.
        return /^\/climber\/ascent\.aspx$/i.test(win.parent.location.pathname)
            && new URLSearchParams(win.location.search).get('t')?.toUpperCase() === 'A'
            && win.frameElement === win.parent.document.querySelector('iframe[src*="MasterMap.aspx" i]') ? 'ascent' : 'map';
    } catch { return null; }
}

// Only the isolated MasterMap bridge sees both the trusted picker event and
// the actual renderer. Never infer a choice from the initial menu, a page
// message, or another tab's settings push.
export function createBasemapMemory(win: MapWindow, restoreVector: (picker: HTMLSelectElement) => void) {
    const context = mapContext(win);
    if (!context) return null;
    const picker = () => win.document.querySelector<HTMLSelectElement>('select#selmap');
    let current: SettingsData | undefined;
    let restoring = true;
    let pending: { id: string; chosenAt: number } | undefined;
    const observer = new win.MutationObserver(() => restore());
    const stopRestore = () => { restoring = false; observer.disconnect(); };
    const cancel = () => { stopRestore(); pending = undefined; };
    const restore = () => {
        if (!restoring || !current?.rememberMapLayer || mapContext(win) !== context) return;
        const select = picker();
        const vector = current.rememberedAscentMaptoolkit && (context === 'ascent' || current.maptoolkitAllMaps);
        const code = vector ? MAPTOOLKIT_BASEMAP.code : current.mapLastLayer;
        if (!code) { cancel(); return; }
        if (!select || select.disabled || !Array.from(select.options).some(option => option.value === code && !option.disabled)
            || (vector && !select.dataset.bpbVectorMap)) {
            // Once the menu exists, a missing regional option should not
            // make every tile arriving elsewhere on the map rescan it.
            observer.disconnect();
            observer.observe(select || win.document.documentElement, {
                childList: true, subtree: true, attributeFilter: ['value', 'disabled', 'data-bpb-vector-map'],
            });
            return;
        }
        stopRestore();
        if (vector) {
            restoreVector(select);
        } else if (select.value !== code) {
            select.value = code;
            select.dispatchEvent(new win.Event('change', { bubbles: true }));
        }
    };
    const unsubscribe = settings.subscribe(next => {
        // A push acknowledging a previous native pick can arrive during
        // the next vector load. Only opt-out cancels that pending save.
        if (!next.rememberMapLayer) cancel();
        else if (current && (next.mapLastLayer !== current.mapLastLayer
            || next.rememberedAscentMaptoolkit !== current.rememberedAscentMaptoolkit
            || next.maptoolkitAllMaps !== current.maptoolkitAllMaps)) stopRestore();
        current = next;
    });
    void settings.requireCurrent().then(snapshot => {
        current ??= snapshot;
        restore();
    }, cancel);
    const save = (patch: Partial<SettingsData>, mapChoiceAt = Date.now()) => {
        if (current?.rememberMapLayer === false || mapContext(win) !== context) return;
        void settings.set(patch, { mapChoiceAt }).catch(error => console.warn('Better Peakbagger: could not remember the map layer', error));
    };
    return {
        choose(control: HTMLElement, vector: boolean) {
            const select = picker();
            if (!select || (control !== select && !(control.matches('.bpb-vector-status button[data-bpb-vector-map]')
                && control.dataset.bpbVectorMap === select.dataset.bpbVectorMap))) return;
            cancel();
            if (vector) {
                const id = select.dataset.bpbVectorMap;
                if (id && current?.rememberMapLayer !== false) pending = { id, chosenAt: Date.now() };
            } else if (control === select) {
                // The worker validates the code with the current opt-in.
                save({ mapLastLayer: select.value });
            }
        },
        painted(id: string) {
            if (pending?.id !== id) return;
            const { chosenAt } = pending;
            pending = undefined;
            const select = picker();
            if (select?.dataset.bpbVectorMap === id && select.value === MAPTOOLKIT_BASEMAP.code) {
                save({ rememberedAscentMaptoolkit: true }, chosenAt);
            }
        },
        cancel,
        dispose() { cancel(); unsubscribe(); },
    };
}
