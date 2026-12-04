// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The only code that touches navigator.geolocation and the geolocation
// permission. It reads location once per Use my location or Go to my location
// click, never on its own (even when permission is already granted), and hands the page only the
// coarsened cell: accuracy, altitude, heading, speed and time are dropped here.

import { locationStart, type MapStart } from './peak-map-start.ts';

/** refused: this request was not allowed (not remembered); failed: no position (timeout, unavailable). */
export type LocationState = 'unsupported' | 'idle' | 'denied' | 'locating' | 'located' | 'refused' | 'failed';

export const LOCATION_TIMEOUT_MS = 10_000;
export const LOCATION_MAXIMUM_AGE_MS = 30 * 60_000;

type GeolocationLike = Pick<Geolocation, 'getCurrentPosition'>;
type PermissionStatusLike = Pick<PermissionStatus, 'state' | 'addEventListener' | 'removeEventListener'>;
interface PermissionsLike { query(descriptor: { name: 'geolocation' }): Promise<PermissionStatusLike> }

export interface StartLocationOptions {
    geolocation: GeolocationLike | null | undefined;
    permissions: PermissionsLike | null | undefined;
    /** Called on every state change; `start` is set only when a fix arrives. */
    onChange(state: LocationState, start: MapStart | null): void;
}

export function createStartLocation({ geolocation, permissions, onChange }: StartLocationOptions) {
    let state: LocationState = geolocation ? 'idle' : 'unsupported';
    let token = 0, disposed = false;
    let status: PermissionStatusLike | null = null;
    const set = (next: LocationState, start: MapStart | null = null) => {
        if (disposed || (next === state && !start)) return;
        state = next;
        onChange(next, start);
    };
    const blocked = () => status?.state === 'denied';
    // The browser reports a block, or its removal, through the permission.
    const permissionChanged = () => {
        if (blocked()) { token++; set('denied'); } else if (state === 'denied') set('idle');
    };
    if (geolocation && typeof permissions?.query === 'function') {
        permissions.query({ name: 'geolocation' }).then(result => {
            if (disposed) return;
            status = result;
            result.addEventListener('change', permissionChanged);
            if (blocked()) set('denied');
        }, () => {});
    }
    return {
        get state() { return state; },
        /** Starts one read from a user's click; false when nothing was started. */
        request(): boolean {
            if (disposed || !geolocation || state === 'unsupported' || state === 'denied' || state === 'locating') return false;
            const current = ++token;
            const live = () => !disposed && current === token;
            set('locating');
            try {
                geolocation.getCurrentPosition(position => {
                    if (!live()) return;
                    const start = locationStart(position.coords.latitude, position.coords.longitude);
                    set(start ? 'located' : 'failed', start);
                }, error => {
                    // A refusal that the browser remembers also fires the permission's
                    // change event, which turns this into 'denied'.
                    if (live()) set(blocked() ? 'denied' : error?.code === 1 ? 'refused' : 'failed');
                }, { enableHighAccuracy: false, maximumAge: LOCATION_MAXIMUM_AGE_MS, timeout: LOCATION_TIMEOUT_MS });
            } catch {
                set('failed');
            }
            return true;
        },
        /** Drops a pending read (Load map, a map move or other choice, graphics loss, suspension); an applied fix stays. */
        cancel() {
            token++;
            if (state === 'locating') set('idle');
        },
        /** Another start choice replaced the location: drop it and offer the button again. */
        clear() {
            token++;
            if (state === 'locating' || state === 'located' || state === 'refused' || state === 'failed') set('idle');
        },
        dispose() {
            token++;
            status?.removeEventListener('change', permissionChanged);
            status = null;
            disposed = true;
        },
    };
}

export type StartLocation = ReturnType<typeof createStartLocation>;
