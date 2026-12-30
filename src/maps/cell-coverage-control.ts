// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { CELL_CARRIERS, CELL_CAVEAT, CELL_DATE, CELL_SOURCE } from './cell-coverage.ts';

// The Cell coverage parts both Overlays menus share. Presentation only.
const builder = (doc: Document) => <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
};

/** The date beside the title, and the caveat that stays in every state. */
export function createCellHeading(doc: Document) {
    const node = builder(doc);
    return { date: node('span', 'bpb-cell-date', CELL_DATE), note: node('p', 'bpb-cell-note', CELL_CAVEAT) };
}
export function createCellSource(doc: Document) {
    const node = builder(doc), element = node('p', 'map-layer-source'), link = node('a', '', 'FCC');
    link.href = CELL_SOURCE; link.target = '_blank'; link.rel = 'noopener noreferrer';
    element.append('Source: ', link, ', tiles by the US Forest Service');
    return element;
}
export interface CarrierList { element: HTMLFieldSetElement; update(selected: readonly string[], disabled: boolean): void; }
export function createCarrierList(doc: Document, onCarriers: (carriers: string[]) => void): CarrierList {
    const node = builder(doc), element = node('fieldset', 'bpb-layers-land-types');
    element.append(node('legend', 'bpb-layers-live', 'Carriers'));
    let chosen: readonly string[] = [];
    const boxes = CELL_CARRIERS.map(({ id, label, color }) => {
        const row = node('div', 'bpb-layers-land-type'), choice = node('label'), box = node('input'), swatch = node('i');
        row.dataset.carrier = id;
        // The menu can sit inside Peakbagger's own form.
        box.type = 'checkbox'; box.setAttribute('form', '');
        swatch.style.backgroundColor = `rgb(${color.join(',')})`; swatch.setAttribute('aria-hidden', 'true');
        choice.append(box, swatch, label);
        const only = node('button', 'bpb-layers-land-only', 'Only'); only.type = 'button'; only.setAttribute('aria-label', `Only ${label}`);
        box.addEventListener('change', () => onCarriers(CELL_CARRIERS.map(carrier => carrier.id)
            .filter(carrier => carrier === id ? box.checked : chosen.includes(carrier))));
        only.addEventListener('click', () => onCarriers([id]));
        row.append(choice, only); element.append(row);
        return { id, box };
    });
    return { element, update(selected, disabled) {
        chosen = selected; element.disabled = disabled;
        for (const { id, box } of boxes) box.checked = selected.includes(id);
    } };
}
