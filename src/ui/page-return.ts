// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Says when the user comes back to this page after using another tab or window.
// Moving between this page and a frame inside it is not leaving: the page keeps
// focus then, although its window reports a blur. Returns less than `gapMs`
// apart are answered at once and then once more when the gap ends, so the last
// one is never lost to work that the first one started.
export function watchPageReturn(win: Window, onReturn: () => void, gapMs: number): { dispose(): void } {
    const doc = win.document;
    let away = doc.hidden, last = -Infinity, settle: number | undefined, trailing: number | undefined;
    const answer = () => {
        trailing = undefined;
        if (doc.hidden) return;
        last = Date.now(); onReturn();
    };
    const back = () => {
        win.clearTimeout(settle);
        if (!away || doc.hidden) return;
        // A window can be uncovered before the user is back in it.
        away = !doc.hasFocus();
        const wait = last + gapMs - Date.now();
        if (wait <= 0) answer(); else trailing ??= win.setTimeout(answer, wait);
    };
    // Focus has not settled while the blur is being delivered.
    const blurred = () => { win.clearTimeout(settle); settle = win.setTimeout(() => { if (!doc.hasFocus()) away = true; }, 0); };
    const visibility = () => { if (doc.hidden) away = true; else back(); };
    doc.addEventListener('visibilitychange', visibility);
    win.addEventListener('blur', blurred); win.addEventListener('focus', back);
    return { dispose() {
        win.clearTimeout(settle); win.clearTimeout(trailing); doc.removeEventListener('visibilitychange', visibility);
        win.removeEventListener('blur', blurred); win.removeEventListener('focus', back);
    } };
}
