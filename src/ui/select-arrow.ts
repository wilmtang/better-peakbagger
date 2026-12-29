// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A dropdown arrow inset like the text. Chrome pins the native one against the
// border of any select with its own colors, and padding does not move it.
// Extension pages get the same arrow from src/theme/panel.css. Injected surfaces
// share no stylesheet, and the site's dark theme and each card's own `background`
// would erase an ordinary rule, so these declarations are inline and important.

// One grey with at least 3:1 on every light and dark control fill, so the arrow
// needs no theme. A rule that fills the select with a color points
// --bpb-select-chevron at --bpb-select-chevron-light.
const chevron = (color: string) => `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='m3 4.5 3 3 3-3' fill='none' stroke='%23${color}' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`;

const DECLARATIONS: readonly (readonly [string, string])[] = [
    ['--bpb-select-chevron-light', chevron('ffffff')],
    ['appearance', 'none'],
    ['padding-right', 'calc(var(--bpb-select-inset, 8px) + 18px)'],
    ['background-image', `var(--bpb-select-chevron, ${chevron('808080')})`],
    ['background-repeat', 'no-repeat'],
    ['background-position', 'right var(--bpb-select-inset, 8px) center'],
    ['background-size', '12px 12px'],
    ['text-overflow', 'ellipsis'],
];

/** Set --bpb-select-inset where a surface's own left padding is not 8px. */
export const insetSelectArrow = (select: HTMLSelectElement): void => {
    for (const [property, value] of DECLARATIONS) select.style.setProperty(property, value, 'important');
};
