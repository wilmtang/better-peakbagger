// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps the floating 3D toggle's anchor in step with the native Leaflet zoom
// control of a same-origin map frame. The coordinators (peak-map.ts,
// gpx-analyzer.ts) measure that control to place the toggle above it. Mounting
// the map reparents and reloads the frame; the frame's load event is a reliable
// re-measure but can trail Leaflet's controls by many frames while a slow page
// loads. Until something re-measures, the toggle keeps the CSS default and then
// jumps once an unrelated action (enabling an overlay) positions it again.
//
// follow() starts a bounded animation-frame loop while the measurement is
// missing. It ends when the control appears (then calls onFound), when a loaded
// document other than the initial about:blank placeholder has no control, at the
// deadline, or on stop(). A reloading frame shows that placeholder, already
// reporting `complete`, until its navigation commits, so it is not an end.

export const NATIVE_ZOOM_FOLLOW_MS = 10_000;

type FrameWindow = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> & { performance: Pick<Performance, 'now'> };

export interface NativeZoomFollowOptions {
    /** The toggle's anchor measurement; null while the native control is absent. */
    measure(): number | null;
    /** The current native map frame, which a coordinator may replace. */
    frame(): HTMLIFrameElement | null;
    /** Re-position once the control exists. */
    onFound(): void;
    timeoutMs?: number;
    win?: FrameWindow;
}

export interface NativeZoomFollow {
    /** Start a bounded follow unless one is pending. Call it when the measure is null. */
    follow(): void;
    /** Cancel a pending frame, e.g. on suspend or dispose. */
    stop(): void;
    readonly active: boolean;
}

const settledWithoutControl = (frame: HTMLIFrameElement | null) => {
    let doc: Document | null = null;
    try { doc = frame?.contentDocument ?? null; } catch { /* A cross-origin frame has no native control to follow. */ }
    return !doc || (doc.readyState === 'complete' && doc.URL !== 'about:blank');
};

export const createNativeZoomFollow = ({
    measure, frame, onFound, timeoutMs = NATIVE_ZOOM_FOLLOW_MS, win = globalThis.window,
}: NativeZoomFollowOptions): NativeZoomFollow => {
    let pending: number | null = null;
    let deadline = 0;
    const stop = () => {
        if (pending !== null) win.cancelAnimationFrame(pending);
        pending = null;
    };
    const step = () => {
        pending = null;
        if (measure() != null) { onFound(); return; }
        if (settledWithoutControl(frame()) || win.performance.now() > deadline) return;
        pending = win.requestAnimationFrame(step);
    };
    return {
        follow() {
            if (pending !== null) return;
            deadline = win.performance.now() + timeoutMs;
            pending = win.requestAnimationFrame(step);
        },
        stop,
        get active() { return pending !== null; },
    };
};
