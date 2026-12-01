// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { createSplitter } from './splitter.ts';

// Shared pointer and keyboard behavior; page owners choose columns and storage.
export type ColumnResizeStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface ColumnResizeOptions {
    wrapper: HTMLElement;
    handle: HTMLElement;
    storage?: ColumnResizeStorage | null;
    storageKey: string;
    initialPercent?: number;
    leftName: string;
    rightName: string;
    leftProperty: string;
    rightProperty: string;
    resizingClass?: string;
}

export interface ColumnResize {
    readonly leftPercent: number;
    applyPercent(value: number): number;
}

const DEFAULT_LEFT_PERCENT = 50;
const MIN_LEFT_PERCENT = 25;
const MAX_LEFT_PERCENT = 75;
const clampPercent = (value: unknown): number => Number.isFinite(Number(value))
    ? Math.min(MAX_LEFT_PERCENT, Math.max(MIN_LEFT_PERCENT, Number(value))) : DEFAULT_LEFT_PERCENT;

const readSavedPercent = (storage: ColumnResizeStorage | null | undefined, fallback: number, storageKey: string): number => {
    try {
        const raw = storage?.getItem(storageKey);
        if (raw == null) return fallback;
        const saved: unknown = JSON.parse(raw);
        const value = typeof saved === 'number'
            ? saved
            : saved && typeof saved === 'object' ? (saved as { leftPercent?: unknown }).leftPercent : undefined;
        return typeof value === 'number' && Number.isFinite(value) ? clampPercent(value) : fallback;
    } catch { return fallback; }
};

const savePercent = (storage: ColumnResizeStorage | null | undefined, leftPercent: number, storageKey: string) => {
    try { storage?.setItem(storageKey, JSON.stringify({ leftPercent })); }
    catch { /* Page storage can be unavailable in hardened browsing modes. */ }
};

export function createColumnResize({
    wrapper,
    handle,
    storage,
    storageKey,
    initialPercent = 50,
    leftName,
    rightName,
    leftProperty,
    rightProperty,
    resizingClass = 'bpb-column-resizing',
}: ColumnResizeOptions): ColumnResize {
    const doc = wrapper.ownerDocument;
    handle.classList.add('bpb-column-resize-handle');
    const storageArea = (() => {
        if (storage) return storage;
        try { return doc.defaultView?.localStorage ?? null; }
        catch { return null; }
    })();
    const show = (leftPercent: number) => {
        wrapper.style.setProperty(leftProperty, `${leftPercent}fr`);
        wrapper.style.setProperty(rightProperty, `${100 - leftPercent}fr`);
        wrapper.dataset.leftPercent = String(leftPercent);
    };
    const splitter = createSplitter({
        handle,
        value: readSavedPercent(storageArea, initialPercent, storageKey),
        bounds: () => ({ min: MIN_LEFT_PERCENT, max: MAX_LEFT_PERCENT }),
        perPixel: () => {
            const available = wrapper.getBoundingClientRect().width - handle.getBoundingClientRect().width;
            return available > 0 ? 100 / available : null;
        },
        apply: show,
        commit: () => savePercent(storageArea, splitter.value, storageKey),
        reset: () => { show(clampPercent(initialPercent)); return clampPercent(initialPercent); },
        step: 1,
        bigStep: 5,
        valueText: value => `${leftName} ${Math.round(value)}%; ${rightName} ${100 - Math.round(value)}%`,
        menu: { label: 'Column widths', reset: 'Reset column widths', actions: [
            { label: `More room for ${leftName.toLowerCase()}`, delta: 5 },
            { label: `More room for ${rightName.toLowerCase()}`, delta: -5 },
        ] },
        resizingClass,
    });
    show(splitter.value);
    const applyPercent = (value: number): number => { splitter.set(value); show(splitter.value); return splitter.value; };
    return { get leftPercent() { return splitter.value; }, applyPercent };
}
