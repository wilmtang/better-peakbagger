// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — Settings → General → Experimental, generated from
// src/settings/experimental-features.ts.

import {
    EXPERIMENTAL_FEATURES, EXPERIMENTAL_FEATURE_IDS, experimentalFeatureEnabled,
} from '../src/settings/experimental-features.ts';
import { mountExperimentalInfo } from '../src/ui/experimental-mark.ts';
import type { Settings, SettingsPatch } from './settings-patch-route.ts';

export function initExperimentalFeatures({ save }: { save: (patch: SettingsPatch) => Promise<Settings> }) {
    const section = document.getElementById('general-experimental')!;
    const card = document.getElementById('experimental-features')!;
    const developmentNote = document.getElementById('experimental-development-note')!;
    const navItem = document.querySelector<HTMLElement>('.side-nav a[href="#general-experimental"]')?.closest('li');
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        node.textContent = text;
        return node;
    };
    const rows = EXPERIMENTAL_FEATURE_IDS.map(id => {
        const { name, description, customerFacing } = EXPERIMENTAL_FEATURES[id];
        const row = element('div', 'row check-row'), label = element('div', 'label');
        const heading = element('div', 'experimental-title'), title = element('label', 'title', name), detail = element('span', 'desc', description);
        const input = element('input', '');
        input.type = 'checkbox'; input.id = `experimental-${id}`;
        title.htmlFor = input.id; detail.id = `${input.id}-desc`;
        input.setAttribute('aria-describedby', detail.id);
        heading.append(title); label.append(heading, detail); row.append(input, label); card.append(row);
        input.addEventListener('change', () => void save({ experimentalFeatures: { [id]: input.checked } }));
        return { id, row, input, customerFacing, showInfo: mountExperimentalInfo(heading, [id]) };
    });
    // The popup's own link leaves for another section; an open popup would cover it.
    const info = document.getElementById('experimental-info')!;
    info.addEventListener('click', event => { if ((event.target as Element).closest('a')) info.hidePopover(); });
    return {
        populate(settings: Settings): void {
            const development = settings.developmentInstall;
            for (const { id, row, input, customerFacing, showInfo } of rows) {
                showInfo(development);
                row.hidden = !customerFacing && !development;
                input.checked = experimentalFeatureEnabled(settings, id);
                input.disabled = development;
            }
            developmentNote.hidden = !development;
            section.hidden = rows.every(({ row }) => row.hidden);
            if (navItem) navItem.hidden = section.hidden;
        },
    };
}
