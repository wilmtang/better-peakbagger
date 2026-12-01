// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { createLayoutMenu } from './layout-menu.ts';

// One accessible window splitter: pointer drag with capture, arrow keys,
// Home/End, Escape and blur cancellation, a double-click and menu reset.
// Owners decide what the value means, how it is shown and where it is kept.
export interface SplitterOptions {
    handle: HTMLElement;
    // The value currently shown, such as a column share or a pane width.
    value: number;
    bounds(): { min: number; max: number };
    // How far the value moves per CSS pixel of rightward pointer travel.
    // Null when there is no room to drag.
    perPixel(): number | null;
    // Show a value the splitter has already clamped.
    apply(value: number): void;
    // A pointer drag starts, and is cancelled: put back what the owner showed
    // before it. Without these, cancelling shows the starting value again.
    begin?(): void;
    restore?(): void;
    // Keep a user's choice: a value, or null for the owner's default.
    commit(value: number | null, source: 'pointer' | 'key' | 'menu'): void;
    // Show the owner's default and return the value it produced.
    reset(): number;
    step: number;
    bigStep: number;
    valueText(value: number): string;
    menu: { label: string; actions: readonly { label: string; delta: number }[]; reset: string };
    // Added to `resizingTarget` while a pointer drag is in progress.
    resizingClass: string;
    resizingTarget?: Element;
}

export interface Splitter {
    readonly value: number;
    // Follow a value the owner already shows, such as a layout change.
    set(value: number): void;
    // Re-read the bounds, as after a layout change, and clamp to them.
    refresh(): void;
    cancel(): void;
    dispose(): void;
}


export function createSplitter(options: SplitterOptions): Splitter {
    const { handle, bounds, perPixel, apply, commit, step, bigStep, valueText, resizingClass } = options;
    const doc = handle.ownerDocument, view = doc.defaultView!;
    const resizing = options.resizingTarget ?? doc.documentElement;
    let value = options.value, suppressClick = false, disposed = false;
    let drag: { pointerId: number; startX: number; start: number; perPixel: number } | null = null;

    const clamp = (next: number) => {
        const { min, max } = bounds();
        return Math.min(Math.max(min, max), Math.max(min, next));
    };
    const describe = () => {
        const { min, max } = bounds();
        for (const [key, text] of Object.entries({ 'aria-valuemin': String(Math.round(min)), 'aria-valuemax': String(Math.round(Math.max(min, max))),
            'aria-valuenow': String(Math.round(value)), 'aria-valuetext': valueText(value) })) handle.setAttribute(key, text);
    };
    const show = (next: number) => { value = clamp(next); apply(value); describe(); return value; };
    for (const [key, text] of Object.entries({ role: 'separator', 'aria-orientation': 'vertical',
        'aria-keyshortcuts': 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End' })) handle.setAttribute(key, text);
    describe();

    // A change that the bounds absorb is not a choice: keep the saved value.
    const choose = (next: number, source: 'pointer' | 'key' | 'menu') => {
        const before = value;
        if (show(next) !== before) commit(value, source);
    };
    const restore = () => { value = clamp(options.reset()); describe(); commit(null, 'menu'); };
    const menu = createLayoutMenu({ handle, label: options.menu.label, actions: () => {
        const { min, max } = bounds();
        return [...options.menu.actions.map(action => ({ label: action.label,
            disabled: action.delta > 0 ? value >= max : value <= min, run: () => choose(value + action.delta, 'menu') })),
        { label: options.menu.reset, run: restore }];
    } });

    const release = (pointerId: number) => {
        try { if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId); }
        catch { /* The browser may already have released capture. */ }
    };
    const finish = (keep: boolean) => {
        if (!drag) return;
        const { pointerId, start } = drag;
        drag = null;
        resizing.classList.remove(resizingClass);
        release(pointerId);
        if (keep) { if (value !== start) commit(value, 'pointer'); }
        else if (options.restore) { options.restore(); value = start; describe(); }
        else show(start);
    };
    const pointerId = (event: PointerEvent) => Number.isInteger(event.pointerId) ? event.pointerId : 1;
    const down = (event: PointerEvent) => {
        if (event.button !== 0 || event.isPrimary === false || drag) return;
        const ratio = perPixel();
        if (!ratio) return;
        menu.close(); suppressClick = false;
        drag = { pointerId: pointerId(event), startX: event.clientX, start: value, perPixel: ratio };
        options.begin?.();
        resizing.classList.add(resizingClass);
        try { handle.setPointerCapture?.(drag.pointerId); }
        catch { /* Capture is an enhancement; window listeners still follow the pointer. */ }
        event.preventDefault();
    };
    const move = (event: PointerEvent) => {
        if (!drag || pointerId(event) !== drag.pointerId) return;
        suppressClick = true;
        show(drag.start + (event.clientX - drag.startX) * drag.perPixel);
        event.preventDefault();
    };
    const up = (event: PointerEvent) => { if (drag && pointerId(event) === drag.pointerId) finish(true); };
    const abandon = (event: PointerEvent) => { if (drag && pointerId(event) === drag.pointerId) finish(false); };
    const key = (event: KeyboardEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey || drag) return;
        const { min, max } = bounds();
        // Arrow keys move the divider itself, whichever side the value measures.
        const toward = Math.sign(perPixel() ?? 1) || 1, amount = event.shiftKey ? bigStep : step;
        const next = event.key === 'ArrowRight' ? value + toward * amount : event.key === 'ArrowLeft' ? value - toward * amount
            : event.key === 'Home' ? min : event.key === 'End' ? max : null;
        if (next === null) return;
        event.preventDefault();
        choose(next, 'key');
    };
    const click = (event: MouseEvent) => {
        if (suppressClick && event.detail !== 0) { suppressClick = false; return; }
        suppressClick = false; menu.toggle();
    };
    const reset = (event: MouseEvent) => { event.preventDefault(); menu.close(); finish(false); restore(); };
    const escape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !drag) return;
        event.preventDefault(); finish(false);
    };
    const blur = () => finish(false);
    handle.addEventListener('pointerdown', down);
    handle.addEventListener('lostpointercapture', abandon);
    handle.addEventListener('keydown', key);
    handle.addEventListener('click', click);
    handle.addEventListener('dblclick', reset);
    view.addEventListener('pointermove', move);
    view.addEventListener('pointerup', up);
    view.addEventListener('pointercancel', abandon);
    view.addEventListener('keydown', escape, true);
    view.addEventListener('blur', blur);

    return {
        get value() { return value; },
        set(next) { if (!drag) { value = clamp(next); describe(); } },
        refresh() { if (!disposed) show(value); },
        cancel: () => finish(false),
        // A handle removed mid-drag never receives its own lostpointercapture.
        dispose() {
            if (disposed) return;
            disposed = true; finish(false); menu.dispose();
            handle.removeEventListener('pointerdown', down);
            handle.removeEventListener('lostpointercapture', abandon);
            handle.removeEventListener('keydown', key);
            handle.removeEventListener('click', click);
            handle.removeEventListener('dblclick', reset);
            view.removeEventListener('pointermove', move);
            view.removeEventListener('pointerup', up);
            view.removeEventListener('pointercancel', abandon);
            view.removeEventListener('keydown', escape, true);
            view.removeEventListener('blur', blur);
        },
    };
}
