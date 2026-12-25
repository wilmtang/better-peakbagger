// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The 3D frame's basemap picker: which choices it offers and how the native
// <select> paints them. The runtime owns selection state, cooldown timing and
// posting the choices to the page's shared Layers menu.

import { ADDED_BASEMAPS_LABEL } from '../maps/vector-basemap.ts';

// added: the extension offers this choice; the others come from Peakbagger's menu.
export interface PickerChoice { id: string; label: string; disabled?: boolean; added?: boolean }

// Drapes by index (the page's layers), the vector
// basemaps by ID, then the empty choice.
export function basemapChoices(drapes: readonly { name: string }[], vectors: readonly { id: string; name: string }[],
    cooling: (id: string) => boolean): PickerChoice[] {
    return [
        ...drapes.map((basemap, index) => ({ id: String(index), label: basemap.name || `Map ${index + 1}`, disabled: false })),
        ...vectors.map(basemap => ({ id: basemap.id, label: basemap.name, disabled: cooling(basemap.id), added: true })),
        { id: 'terrain', label: 'Terrain only', added: true },
    ];
}

export function createFramePicker(doc: Document) {
    let element: HTMLSelectElement | null = null, reservedLabels: string | null = null;
    // Reserve the widest label's width so the picker never jumps; text scales
    // with the font and the arrow does not, so enlarged text stays reserved.
    const reserve = () => {
        const picker = element, metrics = doc.createElement('canvas').getContext('2d');
        const labels = [...picker?.options || []].map(option => option.textContent || '').join('\n');
        if (!picker?.isConnected || !metrics || labels === reservedLabels) return;
        reservedLabels = labels;
        const style = getComputedStyle(picker);
        metrics.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const text = Math.max(...[...picker.options].map(option => metrics.measureText(option.textContent || '').width));
        picker.style.width = `calc(${(text / parseFloat(style.fontSize)).toFixed(3)}em + 40px)`;
    };
    return {
        attach(picker: HTMLSelectElement) { element = picker; },
        detach() { element = null; reservedLabels = null; },
        reserve,
        paint(choices: readonly PickerChoice[], selection: string) {
            if (!element) return;
            const options = (added: boolean) => choices.filter(choice => (choice.added === true) === added).map(choice => {
                const option = doc.createElement('option');
                option.value = choice.id; option.textContent = choice.label; option.disabled = choice.disabled === true;
                return option;
            });
            const group = doc.createElement('optgroup');
            group.label = ADDED_BASEMAPS_LABEL; group.append(...options(true));
            element.replaceChildren(...options(false), group);
            element.value = selection;
            reserve();
        },
    };
}
