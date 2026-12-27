// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — the Slope angle source choice in Map controls.
//
// The choice decides who receives viewed areas, so it is read strictly: a
// failed read selects nothing and offers Retry instead of showing the default.

import { createSlopeComparison } from '../src/maps/slope-accuracy.ts';
import { watchSlopeSource } from '../src/maps/slope-source.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../src/settings/settings-schema.ts';
import type { SettingsStore } from '../src/settings/settings.ts';
import type { Settings, SettingsPatch } from './settings-patch-route.ts';

interface SlopeSourceOptions {
    store: Pick<SettingsStore, 'requireCurrent' | 'subscribe'>;
    save: (patch: SettingsPatch, options: { quiet: true }) => Promise<Settings>;
    flash: (message?: string, options?: { error?: boolean }) => void;
}

export function initSlopeSource({ store, save, flash }: SlopeSourceOptions): void {
    const group = document.getElementById('slope-source') as HTMLFieldSetElement;
    const radios = [...group.querySelectorAll<HTMLInputElement>('input[name="slope-source"]')];
    const failure = document.getElementById('slope-source-failure') as HTMLElement;
    const retry = document.getElementById('slope-source-retry') as HTMLButtonElement;
    document.getElementById('slope-source-comparison')!.append(createSlopeComparison(document).element);

    let confirmed: SlopeProvider | null = null, wanted: SlopeProvider | null = null, saving = false;
    const paint = () => {
        const shown = wanted ?? confirmed;
        for (const radio of radios) { radio.checked = radio.value === shown; radio.disabled = confirmed === null; }
    };
    const reader = watchSlopeSource(store, (source, failed) => {
        confirmed = source;
        paint();
        retry.setAttribute('aria-disabled', String(!source && !failed));
        // Keep the message while a retry reads, so its button does not move.
        if (failed) failure.hidden = false;
        else if (source && !failure.hidden) {
            const focused = document.activeElement === retry;
            failure.hidden = true;
            if (focused) radios.find(radio => radio.checked)?.focus();
        }
    });
    retry.addEventListener('click', () => { if (retry.getAttribute('aria-disabled') !== 'true') reader.refresh(); });

    // Send one choice at a time. Anything picked meanwhile replaces the unsent
    // one, and only the last outcome is announced.
    const flush = async () => {
        if (saving) return;
        saving = true;
        while (wanted && wanted !== confirmed) {
            const sent: SlopeProvider = wanted;
            try {
                confirmed = (await save({ slopeSource: sent }, { quiet: true })).slopeSource;
                if (wanted === sent) flash('Slope source saved.');
            } catch {
                if (wanted !== sent) continue;
                wanted = null;
                flash('Couldn’t save the slope source. Try again.', { error: true });
            }
        }
        wanted = null; saving = false;
        paint();
    };
    for (const radio of radios) radio.addEventListener('change', () => {
        if (!radio.checked || confirmed === null) return;
        wanted = Schema.slopeSource(radio.value);
        void flush();
    });
    paint();
}
