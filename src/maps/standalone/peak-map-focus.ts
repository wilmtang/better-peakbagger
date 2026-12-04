// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Named elements the page controller focuses or tests containment against.
// Components register them with an attachment, so renaming a class cannot
// silently break focus restoration and the names are type-checked.

import { getContext, setContext } from 'svelte';

export type FocusTargetName =
    | 'viewport' | 'loadMap' | 'useLocation' | 'graphicsRetry' | 'basemap' | 'basemapRetry' | 'terrain' | 'compass'
    | 'searchTrigger' | 'searchPanel' | 'inspectMode' | 'pointPanel' | 'locationWeather' | 'panelResize' | 'panelToggle';

export function createFocusTargets() {
    const targets = new Map<FocusTargetName, HTMLElement>();
    const get = (name: FocusTargetName) => {
        const node = targets.get(name);
        return node?.isConnected ? node : null;
    };
    return {
        register: (name: FocusTargetName) => (node: HTMLElement) => {
            targets.set(name, node);
            return () => { if (targets.get(name) === node) targets.delete(name); };
        },
        get,
        focus(name: FocusTargetName) { get(name)?.focus({ preventScroll: true }); },
        is: (name: FocusTargetName, node: unknown) => node instanceof Node && get(name) === node,
        contains: (name: FocusTargetName, node: unknown) => node instanceof Node && !!get(name)?.contains(node),
        // An open panel is registered and not hidden.
        shown: (name: FocusTargetName) => { const node = get(name); return !!node && !node.hidden; },
    };
}

export type FocusTargets = ReturnType<typeof createFocusTargets>;

const KEY = Symbol('peak-map-focus');
export const provideFocusTargets = (targets: FocusTargets) => setContext(KEY, targets);
export const focusTargets = () => getContext<FocusTargets>(KEY);
